import type { EnvironmentId, Host, InfraGraph, InfraNode } from '../model/types';
import { clusterOf, kubernetesAddresses } from '../graph/kubernetes';
import { publishAddressProblem } from '../graph/validation';
import { trace } from './trace';
import type {
  MatrixAccess,
  MatrixCell,
  MatrixColumn,
  ReachabilityMatrix,
  TraceRequest,
  TraceSource,
} from './types';

const placedHost = (graph: InfraGraph, node: InfraNode): Host | undefined =>
  graph.hosts.find((host) => host.id === node.placement?.hostId);

/** Addresses on which `node` publishes `port`, as `<address>:<hostPort>` candidates for `host`. */
function publications(
  host: Host,
  node: InfraNode,
  port: number,
): { address: string; hostPort: number }[] {
  return (node.placement?.publish ?? [])
    .filter(
      (p) =>
        p.containerPort === port && p.protocol === 'tcp' && publishAddressProblem(host, p) === null,
    )
    .map((p) => ({ address: p.hostAddress, hostPort: p.hostPort }));
}

/** A LoadBalancer Service has its own IP; a NodePort Service answers on the public IP of any node. */
function clusterRequests(graph: InfraGraph, node: InfraNode, port: number): string[] {
  const cluster = clusterOf(graph, node);
  if (cluster === null) return [];
  const addresses = kubernetesAddresses(graph);
  const balancer = addresses.loadBalancers.get(node.id);
  const nodePort = addresses.nodePorts.get(node.id);
  const nodeIp = addresses.nodes.get(cluster.id)?.find((n) => n.publicIp !== null)?.publicIp;
  return [
    ...(balancer === undefined ? [] : [`tcp://${balancer}:${String(port)}`]),
    ...(nodePort === undefined || nodeIp == null ? [] : [`tcp://${nodeIp}:${String(nodePort)}`]),
  ];
}

function publicRequests(graph: InfraGraph, node: InfraNode, port: number): string[] {
  if (clusterOf(graph, node) !== null) return clusterRequests(graph, node, port);
  const host = placedHost(graph, node);
  if (host?.publicIp == null) return [];
  const { publicIp } = host;
  return publications(host, node, port)
    .filter((p) => p.address === '0.0.0.0' || p.address === publicIp)
    .map((p) => `tcp://${publicIp}:${String(p.hostPort)}`);
}

function proxyRequests(graph: InfraGraph, node: InfraNode, port: number): string[] {
  const requests: string[] = [];
  for (const proxy of graph.nodes) {
    if (proxy.kind !== 'proxy' || proxy.placement === null) continue;
    const proxyIp = placedHost(graph, proxy)?.publicIp ?? null;
    for (const route of proxy.routes) {
      if (route.targetId !== node.id || route.targetPort !== port) continue;
      const named = route.host !== '' && !route.host.includes('*');
      const host = named ? route.host : proxyIp;
      if (host === null) continue;
      requests.push(`https://${host}${route.pathPrefix}`, `http://${host}${route.pathPrefix}`);
    }
  }
  return requests;
}

function privateRequests(graph: InfraGraph, node: InfraNode, port: number): string[] {
  const host = placedHost(graph, node);
  if (host === undefined) return [];
  return host.interfaces.flatMap((iface) =>
    publications(host, node, port)
      .filter((p) => p.address === '0.0.0.0' || p.address === iface.ip)
      .map((p) => `tcp://${iface.ip}:${String(p.hostPort)}`),
  );
}

function firstReaching(
  graph: InfraGraph,
  source: TraceSource,
  node: InfraNode,
  access: MatrixAccess,
  targets: string[],
): MatrixCell | null {
  for (const target of targets) {
    const request: TraceRequest = { source, target };
    const { outcome } = trace(graph, request);
    if (
      outcome.kind === 'reached' &&
      outcome.target.type === 'service' &&
      outcome.target.id === node.id
    ) {
      return { access, request };
    }
  }
  return null;
}

export function reachabilityMatrix(
  graph: InfraGraph,
  environmentId?: EnvironmentId,
): ReachabilityMatrix {
  const placed = graph.nodes.filter(
    (node) =>
      node.placement !== null &&
      (environmentId === undefined || node.environmentId === environmentId),
  );
  const sources: TraceSource[] = [
    { kind: 'internet' },
    ...placed.map((node): TraceSource => ({ kind: 'service', nodeId: node.id })),
  ];
  const columns: MatrixColumn[] = placed.flatMap((node) =>
    [...new Set(node.listen.map((l) => l.port))].map((port) => ({ nodeId: node.id, port })),
  );

  const cells = sources.map((source) =>
    columns.map((column): MatrixCell | null => {
      const node = placed.find((n) => n.id === column.nodeId);
      if (node === undefined || (source.kind === 'service' && source.nodeId === node.id)) {
        return null;
      }
      const { port } = column;
      const attempts: { access: MatrixAccess; targets: string[] }[] =
        source.kind === 'service'
          ? [
              { access: 'docker-dns', targets: [`tcp://${node.name}:${String(port)}`] },
              { access: 'private-network', targets: privateRequests(graph, node, port) },
              { access: 'public', targets: publicRequests(graph, node, port) },
            ]
          : [
              { access: 'public', targets: publicRequests(graph, node, port) },
              { access: 'via-proxy', targets: proxyRequests(graph, node, port) },
            ];
      for (const attempt of attempts) {
        const cell = firstReaching(graph, source, node, attempt.access, attempt.targets);
        if (cell !== null) return cell;
      }
      return { access: null, request: null };
    }),
  );
  return { sources, columns, cells };
}
