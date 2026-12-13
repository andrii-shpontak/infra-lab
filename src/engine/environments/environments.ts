import { nextPublicIp } from '../graph/factories';
import type { OperationResult } from '../graph/operations';
import { removeNode } from '../graph/operations';
import { attachHost } from '../graph/topology';
import { uniqueName } from '../model/names';
import type {
  Firewall,
  Host,
  HostId,
  InfraGraph,
  InfraNode,
  NodeId,
  Placement,
  ProxyRoute,
} from '../model/types';
import type { Random } from '../random';
import { nodesIn, validateEnvironmentName } from './helpers';
import type { CreatedEnvironment, NewEnvironmentSpec } from './types';

const fail = (reason: string): OperationResult => ({ ok: false, reason });
const succeed = (message: string): OperationResult => ({ ok: true, message });

const MAX_NAME_LENGTH = 63;

interface HostCopy {
  host: Host;
  networkIds: Map<string, string>;
  /** Old address of the original → address of the copy: the public IP and each private-network IP. */
  addresses: Map<string, string>;
}

function copyFirewall(firewall: Firewall, random: Random): Firewall {
  return {
    enabled: firewall.enabled,
    inbound: firewall.inbound.map((rule) => ({
      ...rule,
      id: random.id(),
      ports: { ...rule.ports },
    })),
  };
}

function cloneHost(
  graph: InfraGraph,
  original: Host,
  environmentName: string,
  random: Random,
): HostCopy {
  const taken = graph.hosts.map((host) => host.name);
  const wanted = `${original.name}-${environmentName}`;
  const name =
    wanted.length > MAX_NAME_LENGTH || taken.includes(wanted)
      ? uniqueName(original.name, taken)
      : wanted;

  const networkIds = new Map<string, string>();
  const dockerNetworks = original.dockerNetworks.map((network) => {
    const id = random.id();
    networkIds.set(network.id, id);
    return { ...network, id };
  });
  const publicIp = original.publicIp === null ? null : nextPublicIp(graph);
  const host: Host = {
    id: random.id(),
    name,
    kind: original.kind,
    provider: original.provider,
    region: original.region,
    size: { ...original.size },
    diskGb: original.diskGb,
    publicIp,
    interfaces: [],
    cloudFirewall: copyFirewall(original.cloudFirewall, random),
    hostFirewall: copyFirewall(original.hostFirewall, random),
    dockerNetworks,
    endpoint: original.endpoint === null ? null : original.endpoint.replace(original.name, name),
    publiclyAccessible: original.publiclyAccessible,
    kubernetes:
      original.kubernetes === null
        ? null
        : {
            ...original.kubernetes,
            nodePools: original.kubernetes.nodePools.map((pool) => ({
              ...pool,
              id: random.id(),
              size: { ...pool.size },
            })),
          },
    listeners: original.listeners.map((listener) => ({
      ...listener,
      id: random.id(),
      targets: listener.targets.map((target) => ({ ...target })),
    })),
  };
  graph.hosts.push(host);

  const addresses = new Map<string, string>();
  if (original.publicIp !== null && publicIp !== null) addresses.set(original.publicIp, publicIp);
  for (const iface of original.interfaces) {
    // Attaching only fails when the network ran out of addresses; the copy then simply isn't in it.
    const result = attachHost(graph, host.id, iface.networkId, iface.subnetId ?? undefined);
    const joined = host.interfaces.at(-1);
    if (result.ok && joined !== undefined) addresses.set(iface.ip, joined.ip);
  }
  return { host, networkIds, addresses };
}

function remapPlacement(placement: Placement, copies: Map<HostId, HostCopy>): Placement | null {
  const copy = copies.get(placement.hostId);
  if (copy === undefined) return null;
  return {
    hostId: copy.host.id,
    dockerNetworkIds: placement.dockerNetworkIds.flatMap((id) => {
      const mapped = copy.networkIds.get(id);
      return mapped === undefined ? [] : [mapped];
    }),
    publish: placement.publish.map((publish) => ({
      ...publish,
      hostAddress: copy.addresses.get(publish.hostAddress) ?? publish.hostAddress,
    })),
    kubernetes: placement.kubernetes === null ? null : { ...placement.kubernetes },
  };
}

export function addEnvironment(
  graph: InfraGraph,
  spec: NewEnvironmentSpec,
  random: Random,
): CreatedEnvironment | { error: string } {
  const problem = validateEnvironmentName(spec.name, graph);
  if (problem !== null) return { error: problem };
  if (spec.cloneFrom !== null && !graph.environments.some((e) => e.id === spec.cloneFrom)) {
    return { error: 'The environment to copy from no longer exists.' };
  }

  const environmentId = random.id();
  const nodeIdMap = new Map<NodeId, NodeId>();
  const sources = spec.cloneFrom === null ? [] : nodesIn(graph, spec.cloneFrom);
  for (const source of sources) nodeIdMap.set(source.id, random.id());

  const copies = new Map<HostId, HostCopy>();
  if (spec.placement === 'new-servers') {
    for (const source of sources) {
      const hostId = source.placement?.hostId;
      if (hostId === undefined || copies.has(hostId)) continue;
      const original = graph.hosts.find((host) => host.id === hostId);
      if (original !== undefined) copies.set(hostId, cloneHost(graph, original, spec.name, random));
    }
  }

  const routeCopy = (route: ProxyRoute): ProxyRoute => ({
    ...route,
    id: random.id(),
    targetId: nodeIdMap.get(route.targetId) ?? route.targetId,
  });
  for (const source of sources) {
    const id = nodeIdMap.get(source.id);
    if (id === undefined) continue;
    const copy: InfraNode = structuredClone(source);
    copy.id = id;
    copy.environmentId = environmentId;
    if (copy.kind === 'proxy' && source.kind === 'proxy')
      copy.routes = source.routes.map(routeCopy);
    if (spec.placement === 'none') copy.placement = null;
    else if (spec.placement === 'new-servers' && source.placement !== null) {
      copy.placement = remapPlacement(source.placement, copies);
    }
    graph.nodes.push(copy);
  }

  graph.environments.push({ id: environmentId, name: spec.name, tier: spec.tier });
  return { environmentId, nodeIdMap };
}

export function renameEnvironment(graph: InfraGraph, id: string, name: string): OperationResult {
  const environment = graph.environments.find((candidate) => candidate.id === id);
  if (!environment) return fail('Environment not found.');
  const problem = validateEnvironmentName(name, graph, id);
  if (problem !== null) return fail(problem);
  if (environment.name === name) return succeed(`${name} already has this name.`);
  const previous = environment.name;
  environment.name = name;
  return succeed(`Renamed ${previous} to ${name}.`);
}

export function removeEnvironment(graph: InfraGraph, id: string): OperationResult {
  const environment = graph.environments.find((candidate) => candidate.id === id);
  if (!environment) return fail('Environment not found.');
  if (graph.environments.length === 1) {
    return fail("The last environment can't be removed: a project needs at least one.");
  }
  const members = nodesIn(graph, id);
  for (const node of members) removeNode(graph, node.id);
  graph.environments = graph.environments.filter((candidate) => candidate.id !== id);
  return succeed(
    `Removed ${environment.name} and its ${String(members.length)} service${members.length === 1 ? '' : 's'}.`,
  );
}
