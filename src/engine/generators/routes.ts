import type { InfraGraph, InfraNode, ProxyNode, ProxyRoute } from '../model/types';
import { trace } from '../reachability/trace';
import { dockerNetworksOf, type Group } from './groups';
import type { GeneratorNote } from './types';

export interface ResolvedRoute {
  route: ProxyRoute;
  target: InfraNode;
  /** `host:port` the proxy dials. */
  upstream: string;
  /** The proxy cannot dial the target; `upstream` is the Docker name as a placeholder. */
  unreachable: boolean;
}

export interface RouteHostGroup {
  host: string;
  routes: ResolvedRoute[];
}

function sharesDockerNetwork(proxy: ProxyNode, target: InfraNode, group: Group): boolean {
  if (proxy.placement === null || target.placement === null) {
    return proxy.placement === null && target.placement === null;
  }
  if (proxy.placement.hostId !== target.placement.hostId) return false;
  const proxyNetworks = dockerNetworksOf(proxy, group);
  return dockerNetworksOf(target, group).some((name) => proxyNetworks.includes(name));
}

/** Addresses of the target's server that the proxy's server can reach: shared private networks first, then public. */
function serverAddresses(graph: InfraGraph, proxy: ProxyNode, target: InfraNode): string[] {
  const proxyHost = graph.hosts.find((h) => h.id === proxy.placement?.hostId);
  const targetHost = graph.hosts.find((h) => h.id === target.placement?.hostId);
  if (proxyHost === undefined || targetHost === undefined) return [];
  const shared = new Set(proxyHost.interfaces.map((i) => i.networkId));
  const addresses = targetHost.interfaces.filter((i) => shared.has(i.networkId)).map((i) => i.ip);
  if (targetHost.publicIp !== null) addresses.push(targetHost.publicIp);
  return addresses;
}

function resolveRoute(
  graph: InfraGraph,
  group: Group,
  proxy: ProxyNode,
  route: ProxyRoute,
  target: InfraNode,
): ResolvedRoute {
  const byName = `${target.name}:${String(route.targetPort)}`;
  if (sharesDockerNetwork(proxy, target, group)) {
    return { route, target, upstream: byName, unreachable: false };
  }
  const scheme = target.kind === 'database' ? 'tcp' : 'http';
  for (const ip of serverAddresses(graph, proxy, target)) {
    for (const publish of target.placement?.publish ?? []) {
      if (publish.containerPort !== route.targetPort || publish.protocol !== 'tcp') continue;
      if (publish.hostAddress !== '0.0.0.0' && publish.hostAddress !== ip) continue;
      const address = `${ip}:${String(publish.hostPort)}`;
      const result = trace(graph, {
        source: { kind: 'service', nodeId: proxy.id },
        target: `${scheme}://${address}`,
      });
      if (result.outcome.kind === 'reached') {
        return { route, target, upstream: address, unreachable: false };
      }
    }
  }
  return { route, target, upstream: byName, unreachable: true };
}

/** Routes grouped by host in model order; inside a host, longer prefixes first so `/api` wins over `/`. */
export function resolveRoutes(
  graph: InfraGraph,
  group: Group,
  proxy: ProxyNode,
  notes: GeneratorNote[],
): RouteHostGroup[] {
  const groups: RouteHostGroup[] = [];
  for (const route of proxy.routes) {
    const target = graph.nodes.find((node) => node.id === route.targetId);
    if (target === undefined) {
      notes.push({
        message: `${proxy.name} has a route for ${route.host || 'any host'}${route.pathPrefix} whose target no longer exists, so it was left out.`,
        at: { type: 'service', id: proxy.id },
      });
      continue;
    }
    const resolved = resolveRoute(graph, group, proxy, route, target);
    if (resolved.unreachable) {
      notes.push({
        message: `${proxy.name} cannot reach ${target.name}:${String(route.targetPort)} for ${route.host || 'any host'}${route.pathPrefix}: the config keeps the Docker name as a placeholder. See the audit.`,
        at: { type: 'service', id: proxy.id },
      });
    }
    const existing = groups.find((entry) => entry.host === route.host);
    if (existing) existing.routes.push(resolved);
    else groups.push({ host: route.host, routes: [resolved] });
  }
  for (const entry of groups) {
    entry.routes.sort((a, b) => b.route.pathPrefix.length - a.route.pathPrefix.length);
  }
  return groups;
}

/**
 * Entries of one host that share a path prefix form a load-balanced pool; a lone
 * route is a pool of one. Two routes to the same service count once.
 */
export function poolsOf(group: RouteHostGroup): ResolvedRoute[][] {
  const pools: ResolvedRoute[][] = [];
  for (const entry of group.routes) {
    const pool = pools.find((members) => members[0]?.route.pathPrefix === entry.route.pathPrefix);
    if (pool === undefined) pools.push([entry]);
    else if (!pool.some((member) => member.target.id === entry.target.id)) pool.push(entry);
  }
  return pools;
}

/** `server_name`-style host used by the local variants of the configs. */
export const localHost = (host: string): string => (host === '' ? '' : `${host}.localhost`);
