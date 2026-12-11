import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../counterRandom';
import type {
  DnsRecord,
  DnsZone,
  FirewallRule,
  InfraGraph,
  InfraNode,
  PortPublish,
} from '../model/types';
import { app, first, graphOf, graphWithHosts } from '../testing';
import { createDnsZone, createPrivateNetwork } from './factories';
import { addNetwork, attachHost, placeService } from './topology';
import {
  publishAddressProblem,
  publishConflicts,
  validateDnsRecord,
  validateFirewallRule,
  validateHostName,
  validateInterfaceIp,
} from './validation';

const publish = (
  hostAddress: PortPublish['hostAddress'],
  hostPort: number,
  protocol: PortPublish['protocol'] = 'tcp',
): PortPublish => ({ hostAddress, hostPort, containerPort: 3000, protocol });

function deployed(count: number): { graph: InfraGraph; nodes: InfraNode[] } {
  const { graph } = graphWithHosts('aws', 'hetzner');
  const nodes = Array.from({ length: count }, (_, index) => app(`svc-${String(index)}`));
  graph.nodes.push(...nodes);
  return { graph, nodes };
}

function onHost(
  graph: InfraGraph,
  node: InfraNode,
  hostIndex: number,
  published: PortPublish[],
): void {
  const host = graph.hosts[hostIndex];
  if (!host) throw new Error('host expected');
  placeService(graph, node.id, host.id);
  if (node.placement) node.placement.publish = published;
}

describe('publishConflicts', () => {
  const run = (a: PortPublish, b: PortPublish, hostB = 0) => {
    const { graph, nodes } = deployed(2);
    const [one, two] = nodes;
    if (!one || !two) throw new Error('nodes expected');
    onHost(graph, one, 0, [a]);
    onHost(graph, two, hostB, [b]);
    return publishConflicts(graph);
  };

  it('0.0.0.0 against 127.0.0.1 on the same port conflicts, in either order', () => {
    expect(run(publish('0.0.0.0', 80), publish('127.0.0.1', 80))).toHaveLength(1);
    expect(run(publish('127.0.0.1', 80), publish('0.0.0.0', 80))).toHaveLength(1);
  });
  it('0.0.0.0 against 0.0.0.0 and 127.0.0.1 against 127.0.0.1 conflict', () => {
    expect(run(publish('0.0.0.0', 80), publish('0.0.0.0', 80))).toHaveLength(1);
    expect(run(publish('127.0.0.1', 80), publish('127.0.0.1', 80))).toHaveLength(1);
  });
  it('tcp against udp, different ports and different hosts do not conflict', () => {
    expect(run(publish('0.0.0.0', 53, 'tcp'), publish('0.0.0.0', 53, 'udp'))).toEqual([]);
    expect(run(publish('0.0.0.0', 80), publish('0.0.0.0', 81))).toEqual([]);
    expect(run(publish('0.0.0.0', 80), publish('0.0.0.0', 80), 1)).toEqual([]);
  });
  it('reports the host, both services and the Docker wording for the later bind', () => {
    const { graph, nodes } = deployed(2);
    const [a, b] = nodes;
    if (!a || !b) throw new Error('nodes expected');
    onHost(graph, a, 0, [publish('127.0.0.1', 80)]);
    onHost(graph, b, 0, [publish('0.0.0.0', 80)]);
    expect(publishConflicts(graph)).toEqual([
      {
        hostId: first(graph.hosts).id,
        nodeIds: [a.id, b.id],
        message: 'Bind for 0.0.0.0:80 failed: port is already allocated',
      },
    ]);
  });
  it('ignores services that are not deployed', () => {
    const { graph } = deployed(2);
    expect(publishConflicts(graph)).toEqual([]);
  });
  it('flags one service publishing the same port twice', () => {
    const { graph, nodes } = deployed(1);
    const only = first(nodes);
    onHost(graph, only, 0, [publish('0.0.0.0', 80), publish('0.0.0.0', 80)]);
    expect(publishConflicts(graph)[0]?.nodeIds).toEqual([only.id, only.id]);
  });
});

describe('validateFirewallRule', () => {
  const rule = (patch: Partial<FirewallRule> = {}): FirewallRule => ({
    id: 'r',
    ports: { from: 22, to: 22 },
    protocol: 'tcp',
    source: '0.0.0.0/0',
    description: '',
    ...patch,
  });
  it('accepts a single port, a range and the full range', () => {
    expect(validateFirewallRule(rule())).toBeNull();
    expect(validateFirewallRule(rule({ ports: { from: 8000, to: 8100 } }))).toBeNull();
    expect(validateFirewallRule(rule({ ports: { from: 1, to: 65535 } }))).toBeNull();
  });
  it.each([0, 65536, 1.5, -1])('rejects port %s', (port) => {
    expect(validateFirewallRule(rule({ ports: { from: port, to: 80 } }))).toContain('1 and 65535');
    expect(validateFirewallRule(rule({ ports: { from: 1, to: port } }))).toContain('1 and 65535');
  });
  it('rejects a reversed range', () => {
    expect(validateFirewallRule(rule({ ports: { from: 90, to: 80 } }))).toContain(
      "can't start above",
    );
  });
  it.each(['10.0.0.1', '10.0.0.5/24', 'anyone', '10.0.0.0/33'])('rejects source %j', (source) => {
    expect(validateFirewallRule(rule({ source }))).toContain('Source must be');
  });
  it('accepts a security group source and rejects a malformed one', () => {
    expect(validateFirewallRule(rule({ source: 'sg:alb' }))).toBeNull();
    expect(validateFirewallRule(rule({ source: 'sg:' }))).toContain('security group source');
    expect(validateFirewallRule(rule({ source: 'sg:Not A Name' }))).toContain(
      'security group source',
    );
  });
});

describe('validateInterfaceIp', () => {
  function networkWithTwoHosts() {
    const { graph, hosts } = graphWithHosts('aws', 'hetzner');
    const wg = createPrivateNetwork('wireguard', null, graph, createCounterRandom());
    addNetwork(graph, wg);
    const [a, b] = hosts;
    if (!a || !b) throw new Error('hosts expected');
    attachHost(graph, a.id, wg.id);
    return { graph, a, b, wg };
  }
  it('accepts a free address inside the network', () => {
    const { graph, b, wg } = networkWithTwoHosts();
    expect(validateInterfaceIp(graph, b.id, wg.id, '10.100.0.50')).toBeNull();
  });
  it('lets a host keep its own address', () => {
    const { graph, a, wg } = networkWithTwoHosts();
    expect(validateInterfaceIp(graph, a.id, wg.id, '10.100.0.2')).toBeNull();
  });
  it.each([
    ['not-an-ip', 'not a valid IPv4'],
    ['192.168.0.5', 'outside 10.100.0.0/24'],
    ['10.100.0.0', 'network address'],
    ['10.100.0.1', 'gateway'],
    ['10.100.0.255', 'broadcast'],
    ['10.100.0.2', 'already used by'],
  ])('rejects %s', (ip, fragment) => {
    const { graph, b, wg } = networkWithTwoHosts();
    expect(validateInterfaceIp(graph, b.id, wg.id, ip)).toContain(fragment);
  });
  it('rejects an unknown network', () => {
    const { graph, b } = networkWithTwoHosts();
    expect(validateInterfaceIp(graph, b.id, 'ghost', '10.100.0.9')).toBe('Network not found.');
  });
});

describe('validateHostName', () => {
  it('accepts a fresh name and the host own name', () => {
    const { graph, hosts } = graphWithHosts('aws');
    expect(validateHostName('app-1', graph)).toBeNull();
    expect(validateHostName(first(hosts).name, graph, first(hosts).id)).toBeNull();
  });
  it('rejects bad patterns and duplicates', () => {
    const { graph, hosts } = graphWithHosts('aws');
    expect(validateHostName('Bad_Name', graph)).toContain('Name must be');
    expect(validateHostName('', graph)).toContain('Name must be');
    expect(validateHostName(first(hosts).name, graph)).toBe(
      `Another server is already named "${first(hosts).name}".`,
    );
  });
});

describe('validateDnsRecord', () => {
  const zoneOf = (provider: DnsZone['provider'], records: DnsRecord[] = []): DnsZone => ({
    ...createDnsZone(provider, graphOf(), createCounterRandom()),
    records,
  });
  const rec = (patch: Partial<DnsRecord> = {}): DnsRecord => ({
    id: 'r1',
    name: 'api',
    type: 'A',
    value: '203.0.113.10',
    ttl: 300,
    proxied: false,
    ...patch,
  });

  it('accepts a plain A record', () => {
    expect(validateDnsRecord(zoneOf('route53'), rec())).toBeNull();
  });
  it.each(['203.0.113', 'example.com', '256.0.0.1', ''])('rejects the A value %j', (value) => {
    expect(validateDnsRecord(zoneOf('route53'), rec({ value }))).toContain('IPv4');
  });
  it('requires a host name for a CNAME', () => {
    const zone = zoneOf('route53');
    expect(validateDnsRecord(zone, rec({ type: 'CNAME', value: 'app.example.net' }))).toBeNull();
    expect(validateDnsRecord(zone, rec({ type: 'CNAME', value: 'not a name' }))).toContain(
      'host name',
    );
    expect(validateDnsRecord(zone, rec({ type: 'CNAME', value: '203.0.113.10 ' }))).toContain(
      'host name',
    );
  });
  it('rejects a CNAME on the apex, except in Cloudflare', () => {
    const apex = rec({ name: '@', type: 'CNAME', value: 'app.example.net' });
    expect(validateDnsRecord(zoneOf('route53'), apex)).toBe(
      "A CNAME can't live at the zone apex because the apex also needs SOA and NS records.",
    );
    expect(validateDnsRecord(zoneOf('hetzner-dns'), apex)).toContain('zone apex');
    expect(validateDnsRecord(zoneOf('cloudflare'), apex)).toBeNull();
  });
  it('allows proxying only in Cloudflare and only for A, AAAA and CNAME', () => {
    expect(validateDnsRecord(zoneOf('route53'), rec({ proxied: true }))).toContain("can't proxy");
    expect(validateDnsRecord(zoneOf('cloudflare'), rec({ proxied: true, ttl: 1 }))).toBeNull();
    expect(
      validateDnsRecord(zoneOf('cloudflare'), rec({ type: 'AAAA', value: '::1', proxied: true })),
    ).toBeNull();
    expect(
      validateDnsRecord(
        zoneOf('cloudflare'),
        rec({ type: 'CNAME', value: 'a.example.net', proxied: true }),
      ),
    ).toBeNull();
    expect(
      validateDnsRecord(zoneOf('cloudflare'), rec({ type: 'TXT', value: 'v=spf1', proxied: true })),
    ).toContain('Only A, AAAA and CNAME');
  });
  it('requires a TTL of at least 60 and accepts 1 (Auto) only in Cloudflare', () => {
    expect(validateDnsRecord(zoneOf('route53'), rec({ ttl: 60 }))).toBeNull();
    expect(validateDnsRecord(zoneOf('route53'), rec({ ttl: 59 }))).toContain('at least 60');
    expect(validateDnsRecord(zoneOf('route53'), rec({ ttl: 1 }))).toContain('at least 60');
    expect(validateDnsRecord(zoneOf('route53'), rec({ ttl: 90.5 }))).toContain('whole number');
    expect(validateDnsRecord(zoneOf('cloudflare'), rec({ ttl: 1 }))).toBeNull();
    expect(validateDnsRecord(zoneOf('cloudflare'), rec({ ttl: 30 }))).toContain('1 for Auto');
  });
  it('rejects a CNAME next to another record of the same name, in both directions', () => {
    const a = rec({ id: 'a', name: 'www' });
    const cname = rec({ id: 'c', name: 'WWW', type: 'CNAME', value: 'app.example.net' });
    const zone = zoneOf('route53', [a, cname]);
    expect(validateDnsRecord(zone, cname)).toContain('already has a A record');
    expect(validateDnsRecord(zone, a)).toContain('already has a CNAME record');
  });
  it('does not compare a record with itself or with other names', () => {
    const cname = rec({ id: 'c', name: 'www', type: 'CNAME', value: 'app.example.net' });
    const other = rec({ id: 'a', name: 'api' });
    expect(validateDnsRecord(zoneOf('route53', [cname, other]), cname)).toBeNull();
  });
  it('allows several A records with the same name', () => {
    const one = rec({ id: '1' });
    const two = rec({ id: '2', value: '203.0.113.11' });
    expect(validateDnsRecord(zoneOf('route53', [one, two]), two)).toBeNull();
  });
});

describe('publishAddressProblem', () => {
  const setup = (provider: 'aws' | 'hetzner') => {
    const { graph, hosts } = graphWithHosts(provider);
    const host = first(hosts);
    const vpc = createPrivateNetwork('vpc', provider, graph, {
      id: () => 'vpc',
      secret: () => 's',
    });
    addNetwork(graph, vpc);
    attachHost(graph, host.id, vpc.id);
    return { host, privateIp: host.interfaces[0]?.ip ?? '', publicIp: host.publicIp ?? '' };
  };

  it('accepts 0.0.0.0 and 127.0.0.1', () => {
    const { host } = setup('hetzner');
    expect(publishAddressProblem(host, publish('0.0.0.0', 80))).toBeNull();
    expect(publishAddressProblem(host, publish('127.0.0.1', 80))).toBeNull();
  });
  it('rejects something that is not an IPv4 address', () => {
    const { host } = setup('hetzner');
    expect(publishAddressProblem(host, publish('localhost', 80))).toBe(
      "localhost isn't an IPv4 address.",
    );
  });
  it('accepts the public IP and interface IPs of a non-AWS host', () => {
    const { host, privateIp, publicIp } = setup('hetzner');
    expect(publishAddressProblem(host, publish(publicIp, 80))).toBeNull();
    expect(publishAddressProblem(host, publish(privateIp, 80))).toBeNull();
  });
  it('cannot bind the public IP on EC2: AWS applies NAT', () => {
    const { host, publicIp } = setup('aws');
    expect(publishAddressProblem(host, publish(publicIp, 8080))).toBe(
      `Error starting userland proxy: listen tcp4 ${publicIp}:8080: bind: cannot assign requested address. EC2 instances don't have their public IP on any interface (AWS maps it with NAT), so nothing can bind to it. Use 0.0.0.0.`,
    );
  });
  it('rejects an address the server does not have', () => {
    const { host } = setup('hetzner');
    expect(publishAddressProblem(host, publish('10.9.9.9', 8080))).toBe(
      `Error starting userland proxy: listen tcp4 10.9.9.9:8080: bind: cannot assign requested address. ${host.name} has no such address.`,
    );
  });
});
