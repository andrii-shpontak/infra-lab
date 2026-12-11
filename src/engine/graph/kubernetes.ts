import type {
  Host,
  HostId,
  InfraGraph,
  InfraNode,
  KubernetesCluster,
  NetworkInterface,
  NetworkPolicy,
  NodeId,
} from '../model/types';
import { cidrContains, formatIpv4, parseIpv4 } from '../net/ipv4';

/** Databases carry no resources in the model; the simulation and the manifests agree on this request. */
export const DATABASE_CPU_REQUEST = 0.5;

export const NODE_PORT_MIN = 30000;
export const NODE_PORT_MAX = 32767;

export type Cluster = Host & { kubernetes: KubernetesCluster };

/** k3s ships Traefik in kube-system; any other install of a controller goes into its own namespace. */
export function ingressControllerNamespace(cluster: Cluster): string {
  if (cluster.kubernetes.ingressController !== 'traefik') return 'ingress-nginx';
  return cluster.kubernetes.distribution === 'k3s' ? 'kube-system' : 'traefik';
}

export const isCluster = (host: Host | undefined | null): host is Cluster =>
  host !== undefined &&
  host !== null &&
  host.kind === 'kubernetes-cluster' &&
  host.kubernetes !== null;

export interface ClusterNode {
  name: string;
  poolId: string;
  /** Position among all nodes of the cluster, pools in order. */
  index: number;
  /** Node 0 owns the interface of the host; the others follow it address by address. */
  privateIface: NetworkInterface | null;
  /** `null` for a cluster on a home network. */
  publicIp: string | null;
  cpu: number;
  memoryMb: number;
}

export interface KubernetesAddresses {
  nodes: Map<HostId, ClusterNode[]>;
  /** `LoadBalancer` service → the external IP the cloud assigned. */
  loadBalancers: Map<NodeId, string>;
  /** `NodePort` service → the port opened on every node, chosen by the user or by the cluster. */
  nodePorts: Map<NodeId, number>;
  /** Virtual IP of every service on a cluster. */
  clusterIps: Map<NodeId, string>;
}

const PUBLIC_POOL = { base: parseIpv4('192.0.2.0') ?? 0, first: 10, last: 250 };
const CLUSTER_IP_BASE = parseIpv4('10.96.0.0') ?? 0;

/** FNV-1a: stable across runs, so an address survives unrelated edits of the graph. */
function hash(text: string): number {
  let value = 2166136261;
  for (const char of text) {
    value = Math.imul(value ^ (char.codePointAt(0) ?? 0), 16777619) >>> 0;
  }
  return value;
}

/** First free slot at or after the hashed one, wrapping inside `[first, last]`. */
function slot(key: string, taken: Set<number>, first: number, last: number): number {
  const span = last - first + 1;
  const start = hash(key) % span;
  for (let step = 0; step < span; step += 1) {
    const candidate = first + ((start + step) % span);
    if (!taken.has(candidate)) {
      taken.add(candidate);
      return candidate;
    }
  }
  return first + start;
}

function clusterNodesOf(graph: InfraGraph, host: Cluster, takenPublic: Set<number>): ClusterNode[] {
  const base = host.interfaces[0];
  const network =
    base === undefined ? undefined : graph.networks.find((n) => n.id === base.networkId);
  const baseIp = base === undefined ? null : parseIpv4(base.ip);
  const result: ClusterNode[] = [];
  for (const pool of host.kubernetes.nodePools) {
    for (let n = 1; n <= pool.count; n += 1) {
      const index = result.length;
      const ip = baseIp === null ? null : formatIpv4(baseIp + index);
      const inside =
        base !== undefined &&
        ip !== null &&
        network !== undefined &&
        cidrContains(network.cidr, ip) &&
        (base.subnetId === null ||
          cidrContains(network.subnets.find((s) => s.id === base.subnetId)?.cidr ?? '', ip));
      result.push({
        name: `${host.name}-${pool.name}-${String(n)}`,
        poolId: pool.id,
        index,
        privateIface:
          base !== undefined && ip !== null && inside
            ? { networkId: base.networkId, ip, subnetId: base.subnetId }
            : null,
        publicIp:
          host.provider === 'home'
            ? null
            : formatIpv4(
                PUBLIC_POOL.base +
                  slot(
                    `${host.id}|${pool.id}|${String(n)}`,
                    takenPublic,
                    PUBLIC_POOL.first,
                    PUBLIC_POOL.last,
                  ),
              ),
        cpu: pool.size.cpu,
        memoryMb: pool.size.memoryMb,
      });
    }
  }
  return result;
}

/** Everything the lab derives about a cluster instead of storing: node addresses, load balancer IPs, node ports. */
export function kubernetesAddresses(graph: InfraGraph): KubernetesAddresses {
  const result: KubernetesAddresses = {
    nodes: new Map(),
    loadBalancers: new Map(),
    nodePorts: new Map(),
    clusterIps: new Map(),
  };
  const takenPublic = new Set<number>();
  for (const host of graph.hosts) {
    const ip = host.publicIp === null ? null : parseIpv4(host.publicIp);
    if (ip !== null && ip >= PUBLIC_POOL.base && ip <= PUBLIC_POOL.base + 255) {
      takenPublic.add(ip - PUBLIC_POOL.base);
    }
  }
  const clusters = graph.hosts.filter(isCluster);
  for (const host of clusters) result.nodes.set(host.id, clusterNodesOf(graph, host, takenPublic));

  const takenPorts = new Set<number>();
  for (const node of graph.nodes) {
    const nodePort = node.placement?.kubernetes?.nodePort;
    if (nodePort !== null && nodePort !== undefined) takenPorts.add(nodePort);
  }
  const takenClusterIps = new Set<number>();
  for (const node of graph.nodes) {
    const placement = node.placement;
    if (placement?.kubernetes === null || placement?.kubernetes === undefined) continue;
    if (!clusters.some((host) => host.id === placement.hostId)) continue;
    const { serviceType, nodePort } = placement.kubernetes;
    result.clusterIps.set(
      node.id,
      formatIpv4(CLUSTER_IP_BASE + slot(node.id, takenClusterIps, 10, 65000)),
    );
    if (serviceType === 'LoadBalancer') {
      result.loadBalancers.set(
        node.id,
        formatIpv4(
          PUBLIC_POOL.base +
            slot(`lb|${node.id}`, takenPublic, PUBLIC_POOL.first, PUBLIC_POOL.last),
        ),
      );
    }
    if (serviceType === 'NodePort') {
      result.nodePorts.set(
        node.id,
        nodePort ?? slot(node.id, takenPorts, NODE_PORT_MIN, NODE_PORT_MAX),
      );
    }
  }
  return result;
}

/** The pods of a cluster: every service placed on it. */
export function servicesOn(graph: InfraGraph, host: Host): InfraNode[] {
  return graph.nodes.filter((node) => node.placement?.hostId === host.id);
}

/** Policies of one namespace that select `serviceName`: the ones that name it, and the select-everything ones. */
export function policiesSelecting(
  graph: InfraGraph,
  environmentId: string,
  serviceName: string,
): NetworkPolicy[] {
  return graph.networkPolicies.filter(
    (policy) =>
      policy.environmentId === environmentId &&
      (policy.serviceName === null || policy.serviceName === serviceName),
  );
}

/** A namespace-wide policy with no rules: the "default deny" every guide starts with. */
export const isDefaultDeny = (policy: NetworkPolicy): boolean =>
  policy.serviceName === null && policy.ingress.length === 0;

/** The cluster a service runs on, or `null` for a service on a server, on RDS or not placed. */
export function clusterOf(graph: InfraGraph, node: InfraNode): Cluster | null {
  const host = graph.hosts.find((candidate) => candidate.id === node.placement?.hostId);
  return isCluster(host) ? host : null;
}
