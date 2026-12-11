import type {
  DnsRecord,
  DnsZone,
  Host,
  InfraGraph,
  NodeId,
  PrivateNetwork,
  Subnet,
} from '../model/types';
import { formatIpv4, parseCidr } from '../net/ipv4';

export function containerAddresses(
  graph: InfraGraph,
): Map<NodeId, { dockerNetworkId: string; ip: string }[]> {
  const result = new Map<NodeId, { dockerNetworkId: string; ip: string }[]>();
  for (const host of graph.hosts) {
    const members = graph.nodes.filter((node) => node.placement?.hostId === host.id);
    for (const node of members) result.set(node.id, []);
    for (const network of host.dockerNetworks) {
      const cidr = parseCidr(network.cidr);
      if (cidr === null) continue;
      const broadcast = cidr.network + 2 ** (32 - cidr.prefix) - 1;
      let next = cidr.network + 2;
      for (const node of members) {
        if (!node.placement?.dockerNetworkIds.includes(network.id) || next >= broadcast) continue;
        result.get(node.id)?.push({ dockerNetworkId: network.id, ip: formatIpv4(next) });
        next += 1;
      }
    }
  }
  return result;
}

export interface DnsStep {
  fqdn: string;
  zoneId: string;
  record: DnsRecord;
}

export interface DnsResolution {
  fqdn: string;
  steps: DnsStep[];
  addresses: string[];
  proxied: boolean;
  problem:
    | null
    | { kind: 'nxdomain' }
    | { kind: 'cname-loop'; chain: string[] }
    | { kind: 'external'; target: string };
}

const MAX_CNAME_HOPS = 8;

export function fqdnOf(zone: DnsZone, record: DnsRecord): string {
  return record.name === '@' ? zone.domain : `${record.name}.${zone.domain}`;
}

const normalize = (name: string): string =>
  (name.endsWith('.') ? name.slice(0, -1) : name).toLowerCase();

export function zoneFor(graph: InfraGraph, fqdn: string): DnsZone | null {
  let best: DnsZone | null = null;
  for (const zone of graph.dnsZones) {
    const domain = normalize(zone.domain);
    const covers = fqdn === domain || fqdn.endsWith(`.${domain}`);
    if (covers && (best === null || domain.length > normalize(best.domain).length)) best = zone;
  }
  return best;
}

/** Exact name first, then the closest wildcard: `a.b.preview` tries `*.b.preview`, `*.preview`, `*`. */
function recordsFor(zone: DnsZone, fqdn: string): DnsRecord[] {
  const domain = normalize(zone.domain);
  const relative = fqdn === domain ? '@' : fqdn.slice(0, -(domain.length + 1));
  const named = (name: string): DnsRecord[] =>
    zone.records.filter(
      (record) =>
        record.name.toLowerCase() === name && (record.type === 'A' || record.type === 'CNAME'),
    );
  const exact = named(relative);
  if (exact.length > 0 || relative === '@') return exact;
  const labels = relative.split('.');
  for (let skip = 1; skip <= labels.length; skip += 1) {
    const rest = labels.slice(skip).join('.');
    const matches = named(rest === '' ? '*' : `*.${rest}`);
    if (matches.length > 0) return matches;
  }
  return [];
}

export function resolveDnsName(graph: InfraGraph, fqdn: string): DnsResolution {
  const start = normalize(fqdn);
  const resolution: DnsResolution = {
    fqdn: start,
    steps: [],
    addresses: [],
    proxied: false,
    problem: null,
  };
  const chain = [start];
  let current = start;
  for (;;) {
    const zone = zoneFor(graph, current);
    if (zone === null) {
      resolution.problem =
        chain.length === 1 ? { kind: 'nxdomain' } : { kind: 'external', target: current };
      return resolution;
    }
    const records = recordsFor(zone, current);
    const cname = records.find((record) => record.type === 'CNAME');
    if (cname === undefined) {
      if (records.length === 0) {
        resolution.problem = { kind: 'nxdomain' };
        return resolution;
      }
      for (const record of records) {
        resolution.steps.push({ fqdn: current, zoneId: zone.id, record });
        resolution.addresses.push(record.value);
        if (record.proxied) resolution.proxied = true;
      }
      return resolution;
    }
    resolution.steps.push({ fqdn: current, zoneId: zone.id, record: cname });
    if (cname.proxied) resolution.proxied = true;
    const target = normalize(cname.value);
    if (chain.includes(target) || chain.length > MAX_CNAME_HOPS) {
      resolution.problem = { kind: 'cname-loop', chain: [...chain, target] };
      return resolution;
    }
    chain.push(target);
    current = target;
  }
}

export function hostByPublicIp(graph: InfraGraph, ip: string): Host | null {
  return graph.hosts.find((host) => host.publicIp === ip) ?? null;
}

/** The ALB or RDS instance whose DNS endpoint is `name`. */
export function hostByEndpoint(graph: InfraGraph, name: string): Host | null {
  const wanted = normalize(name);
  return (
    graph.hosts.find((host) => host.endpoint !== null && normalize(host.endpoint) === wanted) ??
    null
  );
}

/** The subnet of each interface of `host` that lives in an AWS VPC with subnets. */
export function subnetPlacements(
  graph: InfraGraph,
  host: Host,
): { iface: Host['interfaces'][number]; network: PrivateNetwork; subnet: Subnet }[] {
  return host.interfaces.flatMap((iface) => {
    const network = graph.networks.find((candidate) => candidate.id === iface.networkId);
    const subnet = network?.subnets.find((candidate) => candidate.id === iface.subnetId);
    return network === undefined || subnet === undefined ? [] : [{ iface, network, subnet }];
  });
}
