import { nodeLabel } from '../environments/helpers';
import { AUDIT_RULES } from '../audit/rules';
import { runAudit } from '../audit/run';
import { deriveEdges } from '../graph/edges';
import type { CloudflareSettings, Host, InfraGraph, InfraNode } from '../model/types';
import { containerState } from '../resources/state';
import { connectionRequest } from '../reachability/suggest';
import { trace } from '../reachability/trace';
import type { TraceRequest, TraceResult } from '../reachability/types';
import type { GoalResult } from './types';

/** A service named the way a mission text names it; without `environment` any environment matches. */
export interface ServiceRef {
  service: string;
  environment?: string;
}

const done = (request: TraceRequest | null): GoalResult => ({
  done: true,
  detail: null,
  trace: request,
});

const notDone = (detail: string, request: TraceRequest | null = null): GoalResult => ({
  done: false,
  detail,
  trace: request,
});

function matches(graph: InfraGraph, node: InfraNode, ref: ServiceRef): boolean {
  if (node.name !== ref.service) return false;
  if (ref.environment === undefined) return true;
  return graph.environments.some(
    (environment) => environment.id === node.environmentId && environment.name === ref.environment,
  );
}

const refLabel = (ref: ServiceRef): string =>
  ref.environment === undefined ? ref.service : `${ref.environment}/${ref.service}`;

export function findService(
  graph: InfraGraph,
  name: string,
  environment?: string,
): InfraNode | undefined {
  return graph.nodes.find((node) =>
    matches(
      graph,
      node,
      environment === undefined ? { service: name } : { service: name, environment },
    ),
  );
}

export function hostOf(graph: InfraGraph, node: InfraNode): Host | undefined {
  return graph.hosts.find((host) => host.id === node.placement?.hostId);
}

/** `null` when the server is missing or has no public address. */
export function publicIpOf(graph: InfraGraph, hostName: string): string | null {
  return graph.hosts.find((host) => host.name === hostName)?.publicIp ?? null;
}

/** For goals that build a target from a server's address: the goal says so when the server is gone. */
export function withPublicIp(
  graph: InfraGraph,
  hostName: string,
  check: (ip: string) => GoalResult,
): GoalResult {
  const ip = publicIpOf(graph, hostName);
  return ip === null ? notDone(`${hostName} doesn't exist or has no public IP.`) : check(ip);
}

function reachedLabel(graph: InfraGraph, result: TraceResult): string {
  if (result.outcome.kind !== 'reached') return 'nothing';
  const { target } = result.outcome;
  if (target.type === 'host') {
    return graph.hosts.find((host) => host.id === target.id)?.name ?? 'a server';
  }
  const node = graph.nodes.find((candidate) => candidate.id === target.id);
  return node === undefined ? 'a service' : nodeLabel(graph, node);
}

function failureDetail(result: TraceResult): string {
  if (result.outcome.kind === 'invalid') return result.outcome.reason;
  const failed = result.hops.filter((hop) => hop.status === 'fail').at(-1);
  return failed?.title ?? 'The request goes nowhere.';
}

export function reaches(graph: InfraGraph, request: TraceRequest, target: ServiceRef): GoalResult {
  const result = trace(graph, request);
  const { outcome } = result;
  if (outcome.kind !== 'reached') return notDone(failureDetail(result), request);
  if (outcome.target.type === 'service') {
    const { id } = outcome.target;
    const node = graph.nodes.find((candidate) => candidate.id === id);
    if (node !== undefined && matches(graph, node, target)) return done(request);
  }
  return notDone(`Reached ${reachedLabel(graph, result)} instead.`, request);
}

/** The request lands on the server itself, e.g. `ssh root@<ip>` answered by sshd. */
export function reachesServer(
  graph: InfraGraph,
  request: TraceRequest,
  hostName: string,
): GoalResult {
  const result = trace(graph, request);
  const { outcome } = result;
  if (outcome.kind !== 'reached') return notDone(failureDetail(result), request);
  if (outcome.target.type === 'host') {
    const { id } = outcome.target;
    if (graph.hosts.find((host) => host.id === id)?.name === hostName) return done(request);
  }
  return notDone(`Reached ${reachedLabel(graph, result)} instead.`, request);
}

export function blocked(graph: InfraGraph, request: TraceRequest): GoalResult {
  const result = trace(graph, request);
  if (result.outcome.kind === 'blocked') return done(request);
  if (result.outcome.kind === 'invalid') return notDone(result.outcome.reason, request);
  return notDone(`It still reaches ${reachedLabel(graph, result)}.`, request);
}

/**
 * Stricter than `blocked`: a proxy answering "no route for this host" still
 * means the port is open to the world, so only a firewall counts.
 */
export function blockedByFirewall(graph: InfraGraph, request: TraceRequest): GoalResult {
  const result = trace(graph, request);
  if (result.outcome.kind === 'invalid') return notDone(result.outcome.reason, request);
  if (result.outcome.kind === 'reached') {
    return notDone(`It still reaches ${reachedLabel(graph, result)}.`, request);
  }
  const last = result.hops.at(-1);
  if (last?.layer === 'cloud-firewall' || last?.layer === 'host-firewall') return done(request);
  return notDone(
    `The port is still open: the request got as far as "${last?.title ?? 'the server'}" before it failed.`,
    request,
  );
}

/** Finds nothing for `ruleIds`; with `filter`, only findings that mention that service count. */
export function auditClean(
  graph: InfraGraph,
  ruleIds: readonly string[],
  filter?: ServiceRef,
): GoalResult {
  const disabled = new Set(
    AUDIT_RULES.filter((rule) => !ruleIds.includes(rule.id)).map((rule) => rule.id),
  );
  const finding = runAudit(graph, disabled).find(
    (candidate) =>
      filter === undefined ||
      candidate.at.some((location) => {
        if (location.type !== 'service') return false;
        const node = graph.nodes.find((n) => n.id === location.id);
        return node !== undefined && matches(graph, node, filter);
      }),
  );
  return finding === undefined ? done(null) : notDone(finding.message, finding.trace);
}

interface Dependency {
  result: GoalResult;
  trace: TraceResult | null;
}

function dependency(graph: InfraGraph, from: ServiceRef, to: ServiceRef): Dependency {
  const source = graph.nodes.find((node) => matches(graph, node, from));
  const target = graph.nodes.find((node) => matches(graph, node, to));
  if (source === undefined)
    return { result: notDone(`${refLabel(from)} doesn't exist.`), trace: null };
  if (target === undefined)
    return { result: notDone(`${refLabel(to)} doesn't exist.`), trace: null };

  const edge = deriveEdges(graph).find(
    (candidate) => candidate.sourceId === source.id && candidate.targetId === target.id,
  );
  const request = edge === undefined ? null : connectionRequest(graph, edge);
  if (request === null) {
    return {
      result: notDone(`${refLabel(from)} doesn't reference ${refLabel(to)} any more.`),
      trace: null,
    };
  }
  const traced = trace(graph, request);
  if (traced.outcome.kind === 'reached' && traced.outcome.target.type === 'service') {
    if (traced.outcome.target.id === target.id) return { result: done(request), trace: traced };
    return {
      result: notDone(`Reached ${reachedLabel(graph, traced)} instead.`, request),
      trace: traced,
    };
  }
  return { result: notDone(failureDetail(traced), request), trace: traced };
}

/** `from` has a variable or route pointing at `to`, and that connection arrives. */
export function dependencyWorks(graph: InfraGraph, from: ServiceRef, to: ServiceRef): GoalResult {
  return dependency(graph, from, to).result;
}

/** Like `dependencyWorks`, and the path crosses a private network or tunnel. */
export function routedPrivately(graph: InfraGraph, from: ServiceRef, to: ServiceRef): GoalResult {
  const { result, trace: traced } = dependency(graph, from, to);
  if (!result.done || traced === null) return result;
  if (traced.hops.some((hop) => hop.at?.type === 'network')) return result;
  return notDone(
    `${refLabel(from)} reaches ${refLabel(to)}, but not over a private network.`,
    result.trace,
  );
}

export function servedThroughCloudflare(
  graph: InfraGraph,
  request: TraceRequest,
  service: ServiceRef,
): GoalResult {
  const result = reaches(graph, request, service);
  if (!result.done) return result;
  const viaCloudflare = trace(graph, request).hops.some(
    (hop) => hop.layer === 'cdn' && hop.status === 'pass',
  );
  return viaCloudflare
    ? result
    : notDone("The request goes straight to the server, not through Cloudflare's proxy.", request);
}

/** The request passes through a hop of `layer` on its way to `service`. */
function servedThrough(
  graph: InfraGraph,
  request: TraceRequest,
  service: ServiceRef,
  layer: 'tunnel' | 'load-balancer' | 'ingress',
  missing: string,
): GoalResult {
  const result = reaches(graph, request, service);
  if (!result.done) return result;
  const through = trace(graph, request).hops.some(
    (hop) => hop.layer === layer && hop.status === 'pass',
  );
  return through ? result : notDone(missing, request);
}

export const servedThroughTunnel = (
  graph: InfraGraph,
  request: TraceRequest,
  service: ServiceRef,
): GoalResult =>
  servedThrough(graph, request, service, 'tunnel', 'The request does not use a Cloudflare Tunnel.');

export const servedThroughLoadBalancer = (
  graph: InfraGraph,
  request: TraceRequest,
  service: ServiceRef,
): GoalResult =>
  servedThrough(
    graph,
    request,
    service,
    'load-balancer',
    'The request does not go through a load balancer.',
  );

/** A setting of the Cloudflare zone for `domain`; `problem` returns what is wrong, or null when it is right. */
export function cloudflareSetting(
  graph: InfraGraph,
  domain: string,
  problem: (settings: CloudflareSettings) => string | null,
): GoalResult {
  const settings = graph.dnsZones.find((zone) => zone.domain === domain)?.cloudflare;
  if (settings === null || settings === undefined) {
    return notDone(`${domain} is not a Cloudflare zone.`);
  }
  const detail = problem(settings);
  return detail === null ? done(null) : notDone(detail);
}

/** A service reaches an address outside the project, e.g. a registry on the internet. */
export function reachesInternet(graph: InfraGraph, from: ServiceRef, target: string): GoalResult {
  const node = graph.nodes.find((candidate) => matches(graph, candidate, from));
  if (node === undefined) return notDone(`${refLabel(from)} doesn't exist.`);
  const request: TraceRequest = { source: { kind: 'service', nodeId: node.id }, target };
  const result = trace(graph, request);
  if (result.outcome.kind === 'reached') return done(request);
  return notDone(failureDetail(result), request);
}

export const servedThroughIngress = (
  graph: InfraGraph,
  request: TraceRequest,
  service: ServiceRef,
): GoalResult =>
  servedThrough(
    graph,
    request,
    service,
    'ingress',
    'The request does not go through an Ingress of a cluster.',
  );

export function containerRunning(
  graph: InfraGraph,
  service: ServiceRef,
  request: TraceRequest | null = null,
): GoalResult {
  const node = graph.nodes.find((candidate) => matches(graph, candidate, service));
  if (node === undefined) return notDone(`${refLabel(service)} doesn't exist.`);
  const state = containerState(graph, node);
  if (state.status === 'running') return done(request);
  return notDone(state.title, request);
}
