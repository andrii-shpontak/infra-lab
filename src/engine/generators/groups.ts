import type { Environment, Host, InfraGraph, InfraNode, PortPublish } from '../model/types';

/** One docker-compose project: the services of one environment on one server, or those not placed anywhere. */
export interface Group {
  host: Host | null;
  environment: Environment;
  nodes: InfraNode[];
  /** Export directory without a trailing slash. */
  dir: string;
}

export function buildGroups(graph: InfraGraph): Group[] {
  const groups: Group[] = [];
  for (const environment of graph.environments) {
    const inEnvironment = graph.nodes.filter((node) => node.environmentId === environment.id);
    // RDS runs its database for you: there is no machine to put a compose project on.
    for (const host of graph.hosts.filter((candidate) => candidate.kind === 'server')) {
      const nodes = inEnvironment.filter((node) => node.placement?.hostId === host.id);
      if (nodes.length > 0) {
        groups.push({ host, environment, nodes, dir: `servers/${host.name}/${environment.name}` });
      }
    }
    // An Ingress is a Kubernetes resource; compose has nothing to say about it.
    const loose = inEnvironment.filter(
      (node) =>
        !graph.hosts.some((host) => host.id === node.placement?.hostId) &&
        !(node.kind === 'proxy' && node.engine === 'ingress'),
    );
    if (loose.length > 0) {
      groups.push({ host: null, environment, nodes: loose, dir: `undeployed/${environment.name}` });
    }
  }
  return groups;
}

/** `my-api` becomes `MY_API`: the prefix of its secrets in `.env`. */
export const envPrefix = (name: string): string => name.toUpperCase().replaceAll('-', '_');

/** Undeployed designs get no publications, except that the proxy opens its own ports so the design can run. */
export function publishesOf(node: InfraNode, group: Group): PortPublish[] {
  if (group.host !== null) return node.placement?.publish ?? [];
  if (node.kind !== 'proxy') return [];
  return node.listen.map((listen) => ({
    hostAddress: '0.0.0.0',
    hostPort: listen.port,
    containerPort: listen.port,
    protocol: 'tcp',
  }));
}

export function dockerNetworksOf(node: InfraNode, group: Group): string[] {
  const host = group.host;
  if (host === null || node.placement === null) return [];
  return node.placement.dockerNetworkIds.flatMap((id) => {
    const network = host.dockerNetworks.find((candidate) => candidate.id === id);
    return network ? [network.name] : [];
  });
}

export const composeProjectName = (group: Group): string =>
  group.host === null ? `${group.environment.name}-undeployed` : group.environment.name;

/** Names of Docker's predefined networks: it refuses to create a user network with one of them. */
export const RESERVED_NETWORK_NAMES = ['default', 'bridge', 'host', 'none'];
