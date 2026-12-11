import {
  DATABASE_CPU_REQUEST,
  isCluster,
  kubernetesAddresses,
  type Cluster,
} from '../graph/kubernetes';
import type { InfraGraph, NodeId } from '../model/types';
import {
  emit,
  serviceAt,
  spawn,
  START_MS,
  type Instance,
  type Service,
  type SimState,
} from './state';

/** Kubernetes waits before it declares the pods of an unreachable node lost and recreates them. */
export const EVICTION_MS = 30_000;

export interface SimNode {
  index: number;
  name: string;
  cpu: number;
  down: boolean;
}

export interface ClusterSim {
  host: Cluster;
  nodes: SimNode[];
  /**
   * CPU requested by workloads that are not on the request path. They are spread over the nodes that
   * are up, which stands in for rescheduling them when a node dies.
   */
  background: number;
}

export interface Eviction {
  at: number;
  instance: Instance;
}

export function buildClusters(graph: InfraGraph, onPath: ReadonlySet<NodeId>): ClusterSim[] {
  const addresses = kubernetesAddresses(graph);
  return graph.hosts.filter(isCluster).map((host) => {
    const nodes = (addresses.nodes.get(host.id) ?? []).map((node): SimNode => ({
      index: node.index,
      name: node.name,
      cpu: node.cpu,
      down: false,
    }));
    let background = 0;
    for (const node of graph.nodes) {
      if (node.placement?.hostId !== host.id || onPath.has(node.id)) continue;
      if (node.kind === 'database') background += DATABASE_CPU_REQUEST;
      if (node.kind === 'app') {
        const count =
          node.autoscaling === null
            ? node.replicas
            : Math.min(node.autoscaling.max, Math.max(node.autoscaling.min, node.replicas));
        background += count * node.resources.cpu;
      }
    }
    return { host, nodes, background };
  });
}

export function clusterSimOf(
  state: SimState,
  node: { placement: { hostId: string } | null },
): ClusterSim | null {
  return state.clusters.find((cluster) => cluster.host.id === node.placement?.hostId) ?? null;
}

function requested(state: SimState, cluster: ClusterSim, node: SimNode): number {
  const alive = cluster.nodes.filter((candidate) => !candidate.down).length;
  const share = node.down || alive === 0 ? 0 : cluster.background / alive;
  let total = share;
  for (const service of state.services) {
    for (const instance of service.instances) {
      if (instance.service.cluster === cluster && instance.nodeIndex === node.index) {
        total += service.node.resources.cpu;
      }
    }
  }
  return total;
}

/** The default scheduler spreads replicas of one workload and prefers the least loaded node. */
function pickNode(state: SimState, cluster: ClusterSim, service: Service): SimNode | null {
  const need = service.node.resources.cpu;
  const candidates = cluster.nodes
    .filter((node) => !node.down && requested(state, cluster, node) + need <= node.cpu + 1e-9)
    .map((node) => ({
      node,
      siblings: service.instances.filter((i) => i.nodeIndex === node.index).length,
      load: requested(state, cluster, node),
    }))
    .sort((a, b) => a.siblings - b.siblings || a.load - b.load || a.node.index - b.node.index);
  return candidates[0]?.node ?? null;
}

/** Gives a new pod a node, or leaves it Pending when no node has room for its CPU request. */
export function schedule(state: SimState, instance: Instance, announce: boolean): void {
  const { service } = instance;
  const cluster = service.cluster;
  if (cluster === null) return;
  const node = pickNode(state, cluster, service);
  if (node === null) {
    const wasPending = instance.status === 'pending';
    instance.status = 'pending';
    instance.nodeIndex = null;
    if (!wasPending) {
      const up = cluster.nodes.filter((candidate) => !candidate.down).length;
      emit(
        state,
        'health',
        `${instance.label} is Pending: 0/${String(up)} nodes have ${String(service.node.resources.cpu)} CPU left to request (Insufficient cpu), so the scheduler cannot place it.`,
        serviceAt(service.node),
      );
    }
    return;
  }
  const now = state.sim.t;
  instance.nodeIndex = node.index;
  if (instance.status === 'pending') {
    instance.status = 'starting';
    instance.listensAt = now + START_MS;
  }
  if (announce) {
    emit(
      state,
      'health',
      `${instance.label} is scheduled on ${node.name}; it needs ${String(START_MS / 1000)} s to start.`,
      serviceAt(service.node),
    );
  }
}

export function nodeName(cluster: ClusterSim, index: number | null): string {
  return cluster.nodes.find((node) => node.index === index)?.name ?? 'no node';
}

export function killNode(state: SimState, hostId: string, nodeIndex: number): void {
  const cluster = state.clusters.find((candidate) => candidate.host.id === hostId);
  const node = cluster?.nodes.find((candidate) => candidate.index === nodeIndex);
  if (cluster === undefined || node === undefined) {
    emit(state, 'info', 'That cluster node is not part of the simulation.');
    return;
  }
  if (node.down) {
    emit(state, 'info', `${node.name} is already down.`);
    return;
  }
  const now = state.sim.t;
  node.down = true;
  const lost: string[] = [];
  for (const service of state.services) {
    for (const instance of service.instances) {
      if (instance.service.cluster !== cluster || instance.nodeIndex !== nodeIndex) continue;
      state.acc.errors['502'] += instance.queue;
      instance.queue = 0;
      instance.status = 'crashed';
      instance.restartAt = null;
      lost.push(instance.label);
      state.evictions.push({ at: now + EVICTION_MS, instance });
    }
  }
  for (const database of state.databases) {
    if (database.cluster === cluster && database.nodeIndex === nodeIndex) {
      database.down = true;
      database.recoverAt = now + EVICTION_MS + START_MS;
      lost.push(database.node.name);
    }
  }
  emit(
    state,
    'chaos',
    `Node ${node.name} went down${lost.length === 0 ? '' : `: ${lost.join(', ')} stopped with it`}. Kubernetes waits about ${String(EVICTION_MS / 1000)} s before it treats the pods as lost and recreates them on other nodes, if they have room.`,
    { type: 'host', id: hostId },
  );
}

export function restoreNode(state: SimState, hostId: string, nodeIndex: number): void {
  const cluster = state.clusters.find((candidate) => candidate.host.id === hostId);
  const node = cluster?.nodes.find((candidate) => candidate.index === nodeIndex);
  if (cluster === undefined || node === undefined || !node.down) {
    emit(state, 'info', 'That node is not down.');
    return;
  }
  node.down = false;
  const now = state.sim.t;
  state.evictions = state.evictions.filter((eviction) => {
    const keep =
      eviction.instance.nodeIndex !== nodeIndex || eviction.instance.service.cluster !== cluster;
    if (!keep) eviction.instance.restartAt = now + 5_000;
    return keep;
  });
  emit(
    state,
    'chaos',
    `Node ${node.name} is back. Pods that were not recreated yet restart on it in 5 s.`,
    { type: 'host', id: hostId },
  );
}

/** Evicts the pods of dead nodes, retries Pending pods and brings back databases that lost their node. */
export function advanceCluster(state: SimState, now: number): void {
  if (state.clusters.length === 0) return;
  const due = state.evictions.filter((eviction) => eviction.at <= now);
  state.evictions = state.evictions.filter((eviction) => eviction.at > now);
  for (const { instance } of due) {
    const { service } = instance;
    const cluster = service.cluster;
    if (cluster === null || !service.instances.includes(instance)) continue;
    service.instances = service.instances.filter((candidate) => candidate !== instance);
    emit(
      state,
      'health',
      `${instance.label} was on ${nodeName(cluster, instance.nodeIndex)}, which is still down: the ReplicaSet creates a replacement.`,
      serviceAt(service.node),
    );
    const fresh = spawn(state, service, { version: instance.version, broken: instance.broken });
    if (fresh.status !== 'pending') {
      emit(
        state,
        'health',
        `${fresh.label} is scheduled on ${nodeName(cluster, fresh.nodeIndex)}; it needs ${String(START_MS / 1000)} s to start.`,
        serviceAt(service.node),
      );
    }
  }
  for (const service of state.services) {
    for (const instance of service.instances) {
      if (instance.status === 'pending') schedule(state, instance, true);
    }
  }
  for (const database of state.databases) {
    if (!database.down || database.recoverAt === null || now < database.recoverAt) continue;
    const cluster = database.cluster;
    if (cluster === null) continue;
    const node = cluster.nodes.find((candidate) => !candidate.down);
    if (node === undefined) continue;
    database.down = false;
    database.recoverAt = null;
    database.nodeIndex = node.index;
    emit(
      state,
      'health',
      `${database.node.name} is running again on ${node.name}${database.node.volume === null ? ', but its data is gone: without a PersistentVolumeClaim the data lived in the pod' : ', with its PersistentVolumeClaim reattached'}.`,
      serviceAt(database.node),
    );
  }
}
