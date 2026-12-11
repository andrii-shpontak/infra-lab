import type { Host, HostId, InfraGraph, NodeId, PrivateNetwork } from '../model/types';
import { DEFAULT_KUBERNETES_PLACEMENT } from '../model/defaults';
import { NODE_NAME_PATTERN } from '../model/names';
import { nextFreeIp } from '../net/ipv4';
import { securityGroupHost, securityGroupSource } from '../net/securityGroup';
import { HOST_PROVIDERS } from '../providers';
import type { OperationResult } from './operations';

const fail = (reason: string): OperationResult => ({ ok: false, reason });
const succeed = (message: string): OperationResult => ({ ok: true, message });

export function nameProblem(
  name: string,
  others: readonly { id: string; name: string }[],
  selfId: string | undefined,
  noun: string,
): string | null {
  if (!NODE_NAME_PATTERN.test(name)) {
    return 'Name must be 1-63 characters: lower-case letters, digits and hyphens, starting with a letter and not ending with a hyphen.';
  }
  if (others.some((other) => other.name === name && other.id !== selfId)) {
    return `Another ${noun} is already named "${name}".`;
  }
  return null;
}

export function addHost(graph: InfraGraph, host: Host): void {
  graph.hosts.push(host);
}

export function removeHost(graph: InfraGraph, id: HostId): void {
  graph.hosts = graph.hosts.filter((host) => host.id !== id);
  for (const node of graph.nodes) {
    if (node.placement?.hostId === id) node.placement = null;
  }
  for (const host of graph.hosts) {
    for (const listener of host.listeners) {
      listener.targets = listener.targets.filter((target) => target.hostId !== id);
    }
  }
}

export function renameHost(graph: InfraGraph, id: HostId, name: string): OperationResult {
  const host = graph.hosts.find((candidate) => candidate.id === id);
  if (!host) return fail('Server not found.');
  const problem = nameProblem(name, graph.hosts, id, 'server');
  if (problem !== null) return fail(problem);
  if (host.name === name) return succeed(`${name} already has this name.`);
  const previous = host.name;
  host.name = name;
  for (const other of graph.hosts) {
    for (const rule of other.cloudFirewall.inbound) {
      if (securityGroupHost(rule.source) === previous) rule.source = securityGroupSource(name);
    }
  }
  return succeed(`Renamed ${previous} to ${name}.`);
}

export function addNetwork(graph: InfraGraph, network: PrivateNetwork): void {
  graph.networks.push(network);
}

export function removeNetwork(graph: InfraGraph, id: string): void {
  graph.networks = graph.networks.filter((network) => network.id !== id);
  const managedHere = graph.hosts.filter(
    (host) => host.kind !== 'server' && host.interfaces.some((iface) => iface.networkId === id),
  );
  // An ALB or RDS instance exists only inside its VPC, so it goes away with it.
  for (const host of managedHere) removeHost(graph, host.id);
  for (const host of graph.hosts) {
    host.interfaces = host.interfaces.filter((iface) => iface.networkId !== id);
  }
}

export function renameNetwork(graph: InfraGraph, id: string, name: string): OperationResult {
  const network = graph.networks.find((candidate) => candidate.id === id);
  if (!network) return fail('Network not found.');
  const problem = nameProblem(name, graph.networks, id, 'network');
  if (problem !== null) return fail(problem);
  if (network.name === name) return succeed(`${name} already has this name.`);
  const previous = network.name;
  network.name = name;
  return succeed(`Renamed ${previous} to ${name}.`);
}

/**
 * In an AWS VPC with subnets the interface lands in `subnetId` (the first public subnet when
 * omitted). An ALB or RDS instance spans several subnets, so it may join the same VPC again
 * through a subnet it is not in yet.
 */
export function attachHost(
  graph: InfraGraph,
  hostId: HostId,
  networkId: string,
  subnetId?: string,
): OperationResult {
  const host = graph.hosts.find((candidate) => candidate.id === hostId);
  const network = graph.networks.find((candidate) => candidate.id === networkId);
  if (!host) return fail('Server not found.');
  if (!network) return fail('Network not found.');

  if (network.kind === 'vpc' && network.provider !== null && network.provider !== host.provider) {
    const owner = HOST_PROVIDERS[network.provider];
    return fail(
      `${owner.label} ${owner.vpcLabel ?? 'network'} only accepts ${owner.label} machines. Join servers across providers with a WireGuard network instead.`,
    );
  }
  const spansSubnets = host.kind !== 'server';
  const subnet =
    network.subnets.length === 0
      ? undefined
      : (network.subnets.find((candidate) =>
          subnetId === undefined
            ? candidate.route === 'internet-gateway'
            : candidate.id === subnetId,
        ) ?? (subnetId === undefined ? network.subnets[0] : undefined));
  if (subnetId !== undefined && subnet === undefined) {
    return fail(`${network.name} has no such subnet.`);
  }
  const already = host.interfaces.some(
    (iface) =>
      iface.networkId === networkId && (!spansSubnets || iface.subnetId === (subnet?.id ?? null)),
  );
  if (already) return fail(`${host.name} is already in ${subnet?.name ?? network.name}.`);

  const taken = graph.hosts.flatMap((other) =>
    other.interfaces.filter((iface) => iface.networkId === networkId).map((iface) => iface.ip),
  );
  const range = subnet?.cidr ?? network.cidr;
  const ip = nextFreeIp(range, taken);
  if (ip === null)
    return fail(`${subnet?.name ?? network.name} (${range}) has no free addresses left.`);
  host.interfaces.push({ networkId, ip, subnetId: subnet?.id ?? null });
  return succeed(
    `${host.name} joined ${network.name}${subnet === undefined ? '' : ` (${subnet.name})`} as ${ip}.`,
  );
}

/** Moves the interface of `host` in `networkId` into another subnet, giving it the first free address there. */
export function setInterfaceSubnet(
  graph: InfraGraph,
  hostId: HostId,
  networkId: string,
  currentSubnetId: string | null,
  subnetId: string,
): OperationResult {
  const host = graph.hosts.find((candidate) => candidate.id === hostId);
  const network = graph.networks.find((candidate) => candidate.id === networkId);
  if (!host || !network) return fail('Server or network not found.');
  const iface = host.interfaces.find(
    (candidate) => candidate.networkId === networkId && candidate.subnetId === currentSubnetId,
  );
  const subnet = network.subnets.find((candidate) => candidate.id === subnetId);
  if (!iface) return fail(`${host.name} has no such interface in ${network.name}.`);
  if (!subnet) return fail(`${network.name} has no such subnet.`);
  if (
    host.interfaces.some((other) => other.networkId === networkId && other.subnetId === subnetId)
  ) {
    return fail(`${host.name} already has an interface in ${subnet.name}.`);
  }
  const taken = graph.hosts.flatMap((other) =>
    other.interfaces
      .filter((candidate) => candidate.networkId === networkId)
      .map((candidate) => candidate.ip),
  );
  const ip = nextFreeIp(subnet.cidr, taken);
  if (ip === null) return fail(`${subnet.name} (${subnet.cidr}) has no free addresses left.`);
  iface.subnetId = subnet.id;
  iface.ip = ip;
  return succeed(`${host.name} moved to ${subnet.name} as ${ip}.`);
}

export function detachHost(graph: InfraGraph, hostId: HostId, networkId: string): OperationResult {
  const host = graph.hosts.find((candidate) => candidate.id === hostId);
  if (!host) return fail('Server not found.');
  const network = graph.networks.find((candidate) => candidate.id === networkId);
  if (!host.interfaces.some((iface) => iface.networkId === networkId)) {
    return fail(`${host.name} is not in ${network?.name ?? 'this network'}.`);
  }
  host.interfaces = host.interfaces.filter((iface) => iface.networkId !== networkId);
  return succeed(`${host.name} left ${network?.name ?? 'the network'}.`);
}

export function placeService(graph: InfraGraph, nodeId: NodeId, hostId: HostId): OperationResult {
  const node = graph.nodes.find((candidate) => candidate.id === nodeId);
  const host = graph.hosts.find((candidate) => candidate.id === hostId);
  if (!node) return fail('Service not found.');
  if (!host) return fail('Server not found.');
  if (node.placement?.hostId === hostId) {
    return succeed(`${node.name} is already on ${host.name}.`);
  }
  if (host.kind === 'load-balancer') {
    return fail(`${host.name} is a load balancer: it forwards traffic and runs no services.`);
  }
  if (host.kind === 'managed-database') {
    if (node.kind !== 'database') {
      return fail(`${host.name} is an RDS instance: only a database can run on it.`);
    }
    if (graph.nodes.some((other) => other.id !== nodeId && other.placement?.hostId === hostId)) {
      return fail(`${host.name} is an RDS instance and already holds its one database.`);
    }
    node.placement = { hostId, dockerNetworkIds: [], publish: [], kubernetes: null };
    return succeed(`Moved ${node.name} to ${host.name}.`);
  }
  if (host.kind === 'kubernetes-cluster') {
    if (node.kind === 'proxy' && node.engine === 'cloudflared') {
      return fail(`${node.name} is a tunnel connector and has no place on a cluster.`);
    }
    node.placement = {
      hostId,
      dockerNetworkIds: [],
      publish: [],
      kubernetes: node.placement?.kubernetes ?? { ...DEFAULT_KUBERNETES_PLACEMENT },
    };
    return succeed(`Moved ${node.name} to ${host.name}.`);
  }
  if (node.kind === 'proxy' && node.engine === 'ingress') {
    return fail(`${node.name} is an Ingress: it only works on a Kubernetes cluster.`);
  }
  const firstNetwork = host.dockerNetworks[0];
  if (!firstNetwork) return fail(`${host.name} has no Docker network. Add one first.`);
  node.placement = {
    hostId,
    dockerNetworkIds: [firstNetwork.id],
    publish: node.placement?.publish ?? [],
    kubernetes: null,
  };
  return succeed(`Moved ${node.name} to ${host.name}.`);
}

export function unplaceService(graph: InfraGraph, nodeId: NodeId): OperationResult {
  const node = graph.nodes.find((candidate) => candidate.id === nodeId);
  if (!node) return fail('Service not found.');
  if (node.placement === null) return succeed(`${node.name} is not deployed anywhere.`);
  node.placement = null;
  return succeed(`${node.name} is no longer deployed.`);
}

export function removeDockerNetwork(
  graph: InfraGraph,
  hostId: HostId,
  dockerNetworkId: string,
): OperationResult {
  const host = graph.hosts.find((candidate) => candidate.id === hostId);
  if (!host) return fail('Server not found.');
  const network = host.dockerNetworks.find((candidate) => candidate.id === dockerNetworkId);
  if (!network) return fail(`${host.name} has no such Docker network.`);
  host.dockerNetworks = host.dockerNetworks.filter((candidate) => candidate.id !== dockerNetworkId);
  for (const node of graph.nodes) {
    if (node.placement?.hostId === hostId) {
      node.placement.dockerNetworkIds = node.placement.dockerNetworkIds.filter(
        (id) => id !== dockerNetworkId,
      );
    }
  }
  return succeed(`Removed Docker network ${network.name} from ${host.name}.`);
}
