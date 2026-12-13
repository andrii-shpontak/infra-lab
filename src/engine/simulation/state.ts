import { deriveEdges } from '../graph/edges';
import type {
  AppNode,
  DatabaseNode,
  HostId,
  InfraGraph,
  InfraNode,
  LoadBalancingPolicy,
  NodeId,
  ProxyHealthChecks,
  ProxyNode,
} from '../model/types';
import { connectionRequest } from '../reachability/suggest';
import { containerState, downReplicas } from '../resources/state';
import { zoneFor } from '../graph/derived';
import { parseTarget } from '../reachability/target';
import { trace } from '../reachability/trace';
import type { TraceLocation, TraceResult } from '../reachability/types';
import { buildClusters, clusterSimOf, schedule, type ClusterSim, type Eviction } from './cluster';
import { mulberry32 } from './prng';
import type { ErrorKind, Simulation, SimulationConfig, TimelineEvent } from './types';

export const STEP_MS = 100;
export const START_MS = 10_000;
export const RESTART_MS = 5_000;

export interface Instance {
  service: Service;
  label: string;
  hostId: HostId;
  /** `pending`: a pod no node has room for. */
  status: 'running' | 'starting' | 'crashed' | 'pending';
  /** Node of the cluster running the pod; `null` outside a cluster or while Pending. */
  nodeIndex: number | null;
  /** While starting: when the process begins to listen. */
  listensAt: number;
  /** While crashed: when Docker restarts it; `null` waits for its server to come back. */
  restartAt: number | null;
  version: 'old' | 'new';
  /** A broken release answers every request with an error and never passes a healthcheck. */
  broken: boolean;
  /** Part of the proxy's upstream list; a new instance with a healthcheck joins only once healthy. */
  inSet: boolean;
  awaitReady: boolean;
  /** Blue-green: running next to the live set, receives nothing until the switch. */
  staged: boolean;
  createdAt: number;
  queue: number;
  arrive: number;
  /** Passive checks: no requests until this time. */
  excludedUntil: number;
  wasExcluded: boolean;
  /** Active checks. */
  excluded: boolean;
  badSince: number | null;
  goodSince: number | null;
  /** Canary analysis: requests sent and failed since the process started listening. */
  reqs: number;
  errs: number;
}

export interface Deployment {
  strategy: AppNode['release']['strategy'];
  broken: boolean;
  startedAt: number;
  fresh: Instance[];
  pending: Instance | null;
  canary: Instance | null;
  observeFrom: number | null;
  promoted: boolean;
  switched: boolean;
}

export interface Service {
  node: AppNode;
  /** Set when the service runs on a Kubernetes cluster: pods are scheduled on its nodes. */
  cluster: ClusterSim | null;
  instances: Instance[];
  counter: number;
  dbs: Database[];
  unreachable: boolean;
  deployment: Deployment | null;
  schemaBreaking: boolean;
  /** Per-instance capacity, base latency, and DB failure share, refreshed every step. */
  mu: number;
  baseMs: number;
  dbFail: number;
  dbDown: boolean;
  servedAcc: number;
  stepServed: number;
  cpuAcc: number;
  cpuSamples: number;
  scaleCpuSum: number;
  scaleCpuSamples: number;
  lowTicks: number;
}

export interface Database {
  node: DatabaseNode;
  hostId: HostId | null;
  /** The trace from a client to it is blocked. */
  unreachable: boolean;
  factor: number;
  util: number;
  connections: number;
  overLimit: boolean;
  effMs: number;
  /** Cluster only: the pod's node died and it is not rescheduled yet. */
  cluster: ClusterSim | null;
  nodeIndex: number | null;
  down: boolean;
  recoverAt: number | null;
}

export interface SecondAcc {
  offered: number;
  ok: number;
  errors: Record<ErrorKind, number>;
  latValues: number[];
  latWeights: number[];
}

export interface SimState {
  graph: InfraGraph;
  sim: Simulation;
  rng: () => number;
  rps: number;
  downHosts: Set<HostId>;
  services: Service[];
  databases: Database[];
  proxies: ProxyNode[];
  /** Name of the ALB that spreads requests over the services, when one sits on the path. */
  balancer: string | null;
  /** Share of requests Cloudflare's cache answers without reaching the origin. */
  cacheHit: number;
  policy: LoadBalancingPolicy;
  health: ProxyHealthChecks;
  blocked: boolean;
  carryMs: number;
  acc: SecondAcc;
  clientBuckets: Map<number, number[]>;
  clusters: ClusterSim[];
  evictions: Eviction[];
  /** One notice per service for an HPA that cannot act. */
  hpaWarned: Set<NodeId>;
}

export const newErrors = (): Record<ErrorKind, number> => ({
  '500': 0,
  '502': 0,
  '503': 0,
  '504': 0,
  unreachable: 0,
});

export function emit(
  state: SimState,
  kind: TimelineEvent['kind'],
  text: string,
  at: TraceLocation | null = null,
): void {
  state.sim.events.push({ t: state.sim.t / 1000, kind, text, at });
}

export const serviceAt = (node: InfraNode): TraceLocation => ({ type: 'service', id: node.id });

export function hostName(state: SimState, hostId: HostId): string {
  return state.graph.hosts.find((host) => host.id === hostId)?.name ?? 'a server';
}

export function isServing(instance: Instance): boolean {
  return instance.status === 'running' && !instance.service.unreachable;
}

/**
 * A started-but-not-ready instance stays out of the traffic only when something in front of it
 * checks readiness: a cluster (readiness probe), an ALB, a proxy with active health checks, or
 * Traefik's Docker provider. A Docker healthcheck alone just labels the container.
 */
function gatesTraffic(state: SimState, service: Service): boolean {
  if (service.node.healthcheck === null) return false;
  return state.health === 'active' || state.proxies.at(-1)?.engine === 'traefik';
}

export function spawn(
  state: SimState,
  service: Service,
  options: { version: 'old' | 'new'; broken: boolean; staged?: boolean; inSet?: boolean },
): Instance {
  const now = state.sim.t;
  const gated = options.staged !== true && gatesTraffic(state, service);
  const hostId = service.node.placement?.hostId ?? '';
  service.counter += 1;
  const instance: Instance = {
    service,
    label: `${service.node.name} #${String(service.counter)}`,
    hostId,
    status: state.downHosts.has(hostId) ? 'crashed' : 'starting',
    listensAt: now + START_MS,
    restartAt: null,
    nodeIndex: null,
    version: options.version,
    broken: options.broken,
    inSet: options.inSet ?? (options.staged !== true && !gated),
    awaitReady: options.inSet === undefined && gated,
    staged: options.staged === true,
    createdAt: now,
    queue: 0,
    arrive: 0,
    excludedUntil: 0,
    wasExcluded: false,
    excluded: false,
    badSince: null,
    goodSince: null,
    reqs: 0,
    errs: 0,
  };
  service.instances.push(instance);
  if (service.cluster !== null && instance.status !== 'crashed') schedule(state, instance, false);
  return instance;
}

function makeService(node: AppNode): Service {
  return {
    node,
    cluster: null,
    instances: [],
    counter: 0,
    dbs: [],
    unreachable: false,
    deployment: null,
    schemaBreaking: false,
    mu: 1,
    baseMs: 0,
    dbFail: 0,
    dbDown: false,
    servedAcc: 0,
    stepServed: 0,
    cpuAcc: 0,
    cpuSamples: 0,
    scaleCpuSum: 0,
    scaleCpuSamples: 0,
    lowTicks: 0,
  };
}

function parseTargetOrDefault(entry: string): { port: number } {
  const parsed = parseTarget(entry);
  return typeof parsed === 'string' ? { port: 443 } : parsed;
}

const pathLabel = (names: string[]): string => {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].map(([name, n]) => (n > 1 ? `${name} ×${String(n)}` : name)).join(' + ');
};

function blockedReason(result: TraceResult): string {
  if (result.outcome.kind === 'invalid') return result.outcome.reason;
  return (
    result.hops.filter((hop) => hop.status === 'fail').at(-1)?.title ?? 'The request goes nowhere.'
  );
}

const CACHE_HOP = "Served from Cloudflare's cache";

/** The cache rule that produced the HIT hop of the trace, as a 0..1 share. */
function cacheHitShare(graph: InfraGraph, entry: string, result: TraceResult): number {
  if (!result.hops.some((hop) => hop.layer === 'cdn' && hop.title.startsWith(CACHE_HOP))) return 0;
  const target = parseTarget(entry);
  if (typeof target === 'string') return 0;
  const rules = zoneFor(graph, target.host)?.cloudflare?.cacheRules ?? [];
  const rule = rules
    .filter((candidate) => target.path.startsWith(candidate.pathPrefix))
    .sort((a, b) => b.pathPrefix.length - a.pathPrefix.length)[0];
  return rule === undefined ? 0 : rule.hitRatioPercent / 100;
}

/** Reads the request path from one trace; nothing else in the simulation looks at the network. */
export function buildState(graph: InfraGraph, config: SimulationConfig): SimState {
  const result = trace(graph, { source: { kind: 'internet' }, target: config.entry });
  const sim: Simulation = {
    config,
    t: 0,
    samples: [],
    events: [],
    path: ['internet'],
    blockedBy: null,
  };
  const state: SimState = {
    graph,
    sim,
    rng: mulberry32(config.seed),
    rps: config.rps,
    downHosts: new Set(),
    services: [],
    databases: [],
    proxies: [],
    balancer: null,
    cacheHit: cacheHitShare(graph, config.entry, result),
    policy: 'round-robin',
    health: 'none',
    blocked: false,
    carryMs: 0,
    acc: { offered: 0, ok: 0, errors: newErrors(), latValues: [], latWeights: [] },
    clientBuckets: new Map(),
    clusters: [],
    evictions: [],
    hpaWarned: new Set(),
  };

  const byId = (id: NodeId): InfraNode | undefined => graph.nodes.find((node) => node.id === id);
  const { outcome } = result;
  if (outcome.kind !== 'reached') {
    state.blocked = true;
    sim.blockedBy = blockedReason(result);
    emit(state, 'info', `Every request to ${config.entry} fails: ${sim.blockedBy}.`);
    return state;
  }

  const proxyIds = [
    ...new Set(
      result.hops.flatMap((hop) =>
        (hop.layer === 'proxy' || hop.layer === 'ingress') && hop.at?.type === 'service'
          ? [hop.at.id]
          : [],
      ),
    ),
  ];
  for (const id of proxyIds) {
    const node = byId(id);
    if (node?.kind === 'proxy') state.proxies.push(node);
  }
  const lastProxy = state.proxies.at(-1);
  if (lastProxy !== undefined) {
    state.policy = lastProxy.loadBalancing.policy;
    const { healthChecks } = lastProxy.loadBalancing;
    // Active probing is nginx Plus only; the open source nginx the generator emits never probes.
    state.health =
      lastProxy.engine === 'nginx' && healthChecks === 'active' ? 'none' : healthChecks;
  }
  const alb = result.hops.flatMap((hop) =>
    hop.layer === 'load-balancer' && hop.at?.type === 'host' ? [hop.at.id] : [],
  );
  const balancer = graph.hosts.find((host) => host.id === alb[0] && host.kind === 'load-balancer');
  if (balancer !== undefined) {
    state.balancer = balancer.name;
    state.health = 'active';
  }
  const unreachableMembers = new Set(
    result.hops.flatMap((hop) =>
      hop.layer === 'proxy' && hop.status === 'warn' && hop.at?.type === 'service'
        ? [hop.at.id]
        : [],
    ),
  );

  const unhealthyHosts = new Set(
    result.hops.flatMap((hop) =>
      hop.layer === 'load-balancer' && hop.status === 'warn' && hop.at?.type === 'host'
        ? [hop.at.id]
        : [],
    ),
  );
  const reached = outcome.target.type === 'service' ? byId(outcome.target.id) : undefined;
  const members: AppNode[] = [];
  if (balancer !== undefined && reached?.kind === 'app') {
    const { port } = parseTargetOrDefault(config.entry);
    const listener =
      balancer.listeners.find(
        (candidate) => candidate.port === port && !candidate.redirectToHttps,
      ) ?? balancer.listeners.find((candidate) => candidate.port === 443);
    for (const target of listener?.targets ?? []) {
      if (unhealthyHosts.has(target.hostId)) continue;
      for (const node of graph.nodes) {
        const listens = node.listen.some((entry) => entry.port === target.port);
        if (node.kind === 'app' && node.placement?.hostId === target.hostId && listens) {
          if (!members.includes(node)) members.push(node);
        }
      }
    }
    if (!members.includes(reached)) members.push(reached);
  } else if (reached?.kind === 'app') {
    const route = lastProxy?.routes.find((candidate) => candidate.targetId === reached.id);
    const group =
      lastProxy === undefined || route === undefined
        ? []
        : lastProxy.routes.filter(
            (other) => other.host === route.host && other.pathPrefix === route.pathPrefix,
          );
    for (const candidate of [reached.id, ...group.map((other) => other.targetId)]) {
      const node = byId(candidate);
      if (node?.kind === 'app' && !members.includes(node)) members.push(node);
    }
  }

  const edges = deriveEdges(graph).filter((edge) => edge.kind === 'reference');
  state.clusters = buildClusters(graph, new Set(members.map((node) => node.id)));
  for (const node of members) {
    const service = makeService(node);
    service.cluster = clusterSimOf(state, node);
    // Pods are scheduled against the requests of the services already placed.
    state.services.push(service);
    // A Service only sends traffic to pods whose readiness probe passes.
    if (service.cluster !== null) state.health = 'active';
    service.unreachable = unreachableMembers.has(node.id);
    for (const edge of edges.filter((candidate) => candidate.sourceId === node.id)) {
      const target = byId(edge.targetId);
      if (target?.kind !== 'database') continue;
      let database = state.databases.find((existing) => existing.node.id === target.id);
      if (database === undefined) {
        const request = connectionRequest(graph, edge);
        const traced = request === null ? null : trace(graph, request);
        database = {
          node: target,
          hostId: target.placement?.hostId ?? null,
          unreachable: traced !== null && traced.outcome.kind !== 'reached',
          factor: 1,
          util: 0,
          connections: 0,
          overLimit: false,
          effMs: target.performance.queryMs,
          cluster: clusterSimOf(state, target),
          nodeIndex: null,
          down: false,
          recoverAt: null,
        };
        if (database.cluster !== null) {
          const nodes = database.cluster.nodes;
          database.nodeIndex =
            nodes[state.databases.length % Math.max(1, nodes.length)]?.index ?? null;
        }
        state.databases.push(database);
      }
      service.dbs.push(database);
    }
    const count =
      node.autoscaling === null
        ? node.replicas
        : Math.min(node.autoscaling.max, Math.max(node.autoscaling.min, node.replicas));
    const resource = containerState(graph, node);
    const lost =
      resource.status === 'restarting' ? count : Math.min(count, downReplicas(graph, node));
    if (lost > 0) {
      emit(
        state,
        'health',
        resource.status === 'restarting'
          ? `${resource.title}.`
          : `${String(lost)} of ${String(count)} ${node.name} instances were killed by the kernel's OOM killer and keep restarting.`,
        serviceAt(node),
      );
    }
    for (let n = 0; n < count; n += 1) {
      const instance = spawn(state, service, { version: 'old', broken: false, inSet: true });
      if (instance.status === 'pending') continue;
      // A container that cannot stay up behaves like one that chaos killed and nothing restarts.
      instance.status = n < lost ? 'crashed' : 'running';
      instance.restartAt = null;
    }
  }

  const middle = [
    ...(state.balancer === null ? [] : [state.balancer]),
    ...state.proxies.map((proxy) => proxy.name),
  ];
  const apps =
    members.length === 0
      ? []
      : [pathLabel(state.services.flatMap((s) => s.instances.map(() => s.node.name)))];
  const tail =
    members.length === 0
      ? reached === undefined
        ? []
        : [reached.name]
      : [...new Set(state.databases.map((database) => database.node.name))];
  sim.path = ['internet', ...middle, ...apps, ...tail];
  emit(state, 'info', `Request path: ${sim.path.join(' → ')}.`);
  if (state.cacheHit > 0) {
    emit(
      state,
      'info',
      `Cloudflare's cache answers about ${String(Math.round(state.cacheHit * 100))}% of the requests: only the rest reaches the origin.`,
    );
  }
  for (const id of unhealthyHosts) {
    emit(
      state,
      'health',
      `${state.balancer ?? 'The load balancer'} keeps ${hostName(state, id)} out of rotation: it fails the health check.`,
    );
  }
  for (const database of state.databases.filter((db) => db.unreachable)) {
    emit(
      state,
      'info',
      `The apps can't reach ${database.node.name}, so every request that needs the database fails with 500.`,
      serviceAt(database.node),
    );
  }
  for (const service of state.services.filter((s) => s.unreachable)) {
    emit(
      state,
      'info',
      `${service.node.name} is in the pool but unreachable from the proxy: it still gets its share of requests, and they fail.`,
      serviceAt(service.node),
    );
  }
  return state;
}
