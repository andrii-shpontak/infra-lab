import type {
  DnsRecord,
  DnsZone,
  FirewallRule,
  Host,
  HostId,
  InfraGraph,
  NodeId,
  PortPublish,
} from '../model/types';
import { NODE_NAME_PATTERN } from '../model/names';
import { isHostname } from '../net/hostname';
import { cidrContains, parseCidr, parseIpv4 } from '../net/ipv4';
import { securityGroupHost } from '../net/securityGroup';
import { DNS_PROVIDERS } from '../providers';
import { nameProblem } from './topology';

export interface PublishConflict {
  hostId: HostId;
  nodeIds: [NodeId, NodeId];
  message: string;
}

const addressesOverlap = (a: PortPublish, b: PortPublish): boolean =>
  a.hostAddress === b.hostAddress || a.hostAddress === '0.0.0.0' || b.hostAddress === '0.0.0.0';

export function publishConflicts(graph: InfraGraph): PublishConflict[] {
  const conflicts: PublishConflict[] = [];
  for (const host of graph.hosts) {
    const entries = graph.nodes.flatMap((node) =>
      node.placement?.hostId === host.id
        ? node.placement.publish.map((publish) => ({ nodeId: node.id, publish }))
        : [],
    );
    for (const [index, later] of entries.entries()) {
      for (const earlier of entries.slice(0, index)) {
        if (
          earlier.publish.hostPort === later.publish.hostPort &&
          earlier.publish.protocol === later.publish.protocol &&
          addressesOverlap(earlier.publish, later.publish)
        ) {
          conflicts.push({
            hostId: host.id,
            nodeIds: [earlier.nodeId, later.nodeId],
            message: `Bind for ${later.publish.hostAddress}:${String(later.publish.hostPort)} failed: port is already allocated`,
          });
        }
      }
    }
  }
  return conflicts;
}

const isPort = (value: number): boolean => Number.isInteger(value) && value >= 1 && value <= 65535;

export function validateFirewallRule(rule: FirewallRule): string | null {
  if (!isPort(rule.ports.from) || !isPort(rule.ports.to)) {
    return 'Ports must be whole numbers between 1 and 65535.';
  }
  if (rule.ports.from > rule.ports.to) {
    return "A port range can't start above where it ends.";
  }
  const group = securityGroupHost(rule.source);
  if (group !== null) {
    return NODE_NAME_PATTERN.test(group)
      ? null
      : 'A security group source is sg: followed by a server name, such as sg:alb.';
  }
  if (parseCidr(rule.source) === null) {
    return 'Source must be an IPv4 CIDR such as 0.0.0.0/0 or 10.0.0.0/16, with the host bits set to zero, or on AWS sg:<server name>.';
  }
  return null;
}

export function validateInterfaceIp(
  graph: InfraGraph,
  hostId: HostId,
  networkId: string,
  ip: string,
): string | null {
  const address = parseIpv4(ip);
  if (address === null) return `"${ip}" is not a valid IPv4 address.`;
  const network = graph.networks.find((candidate) => candidate.id === networkId);
  if (!network) return 'Network not found.';
  const cidr = parseCidr(network.cidr);
  if (cidr === null || !cidrContains(network.cidr, ip)) {
    return `${ip} is outside ${network.cidr}.`;
  }
  const broadcast = cidr.network + 2 ** (32 - cidr.prefix) - 1;
  if (address === cidr.network) return `${ip} is the network address of ${network.cidr}.`;
  if (address === cidr.network + 1) return `${ip} is reserved for the gateway of ${network.cidr}.`;
  if (address === broadcast) return `${ip} is the broadcast address of ${network.cidr}.`;
  const owner = graph.hosts.find(
    (host) =>
      host.id !== hostId &&
      host.interfaces.some((iface) => iface.networkId === networkId && iface.ip === ip),
  );
  if (owner) return `${ip} is already used by ${owner.name} in ${network.name}.`;
  return null;
}

export function validateDnsRecord(zone: DnsZone, record: DnsRecord): string | null {
  const provider = DNS_PROVIDERS[zone.provider];
  if (record.type === 'A' && parseIpv4(record.value) === null) {
    return 'An A record needs an IPv4 address such as 203.0.113.10.';
  }
  if (record.type === 'CNAME' && !isHostname(record.value)) {
    return 'A CNAME needs a host name such as app.example.net.';
  }
  if (record.type === 'CNAME' && record.name === '@' && zone.provider !== 'cloudflare') {
    return "A CNAME can't live at the zone apex because the apex also needs SOA and NS records.";
  }
  if (record.proxied) {
    if (!provider.supportsProxy) {
      return `${provider.label} can't proxy traffic; only Cloudflare can.`;
    }
    if (record.type !== 'A' && record.type !== 'AAAA' && record.type !== 'CNAME') {
      return 'Only A, AAAA and CNAME records can be proxied.';
    }
  }
  const autoTtl = zone.provider === 'cloudflare' && record.ttl === 1;
  if (!autoTtl && (!Number.isInteger(record.ttl) || record.ttl < 60)) {
    return zone.provider === 'cloudflare'
      ? 'TTL must be a whole number of at least 60 seconds, or 1 for Auto.'
      : 'TTL must be a whole number of at least 60 seconds.';
  }
  const name = record.name.toLowerCase();
  const clash = zone.records.find(
    (other) =>
      other.id !== record.id &&
      other.name.toLowerCase() === name &&
      (other.type === 'CNAME' || record.type === 'CNAME'),
  );
  if (clash) {
    return `"${record.name}" already has a ${clash.type} record, and a CNAME can't share a name with any other record.`;
  }
  return null;
}

export function validateHostName(name: string, graph: InfraGraph, selfId?: HostId): string | null {
  return nameProblem(name, graph.hosts, selfId, 'server');
}

/** `null` means Docker would bind the address. */
export function publishAddressProblem(host: Host, publish: PortPublish): string | null {
  const address = publish.hostAddress;
  if (address === '0.0.0.0' || address === '127.0.0.1') return null;
  if (parseIpv4(address) === null) return `${address} isn't an IPv4 address.`;
  const refusal = `Error starting userland proxy: listen tcp4 ${address}:${String(publish.hostPort)}: bind: cannot assign requested address.`;
  if (address === host.publicIp) {
    if (host.provider === 'aws') {
      return `${refusal} EC2 instances don't have their public IP on any interface (AWS maps it with NAT), so nothing can bind to it. Use 0.0.0.0.`;
    }
    return null;
  }
  if (host.interfaces.some((iface) => iface.ip === address)) return null;
  return `${refusal} ${host.name} has no such address.`;
}
