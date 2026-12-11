import { describe, expect, it } from 'vitest';
import { defaultCloudflareSettings } from '../model/defaults';
import type { DnsRecord, DnsZone, InfraGraph } from '../model/types';
import { app, first, graphWithHosts } from '../testing';
import { containerAddresses, fqdnOf, hostByPublicIp, resolveDnsName } from './derived';
import { createDockerNetwork } from './factories';
import { placeService } from './topology';

const record = (
  name: string,
  type: DnsRecord['type'],
  value: string,
  patch: Partial<DnsRecord> = {},
): DnsRecord => ({
  id: `${name}-${type}-${value}`,
  name,
  type,
  value,
  ttl: 300,
  proxied: false,
  ...patch,
});

const zone = (
  domain: string,
  records: DnsRecord[],
  provider: DnsZone['provider'] = 'route53',
): DnsZone => ({
  id: `zone-${domain}`,
  domain,
  provider,
  cloudflare: provider === 'cloudflare' ? defaultCloudflareSettings() : null,
  records,
});

function withZones(...zones: DnsZone[]): InfraGraph {
  const { graph } = graphWithHosts();
  graph.dnsZones = zones;
  return graph;
}

describe('containerAddresses', () => {
  it('numbers services from .2 in graph order, per Docker network', () => {
    const { graph, hosts } = graphWithHosts('aws', 'hetzner');
    const [aws, hetzner] = hosts;
    if (!aws || !hetzner) throw new Error('hosts expected');
    const a = app('a');
    const b = app('b');
    const c = app('c');
    const d = app('d');
    graph.nodes.push(a, b, c, d);
    placeService(graph, a.id, aws.id);
    placeService(graph, b.id, hetzner.id);
    placeService(graph, c.id, aws.id);

    const addresses = containerAddresses(graph);
    const defaultAws = first(aws.dockerNetworks).id;
    expect(addresses.get(a.id)).toEqual([{ dockerNetworkId: defaultAws, ip: '172.18.0.2' }]);
    expect(addresses.get(c.id)).toEqual([{ dockerNetworkId: defaultAws, ip: '172.18.0.3' }]);
    expect(addresses.get(b.id)).toEqual([
      { dockerNetworkId: first(hetzner.dockerNetworks).id, ip: '172.18.0.2' },
    ]);
    expect(addresses.has(d.id)).toBe(false);
  });

  it('gives a service one address per network it joined, and skips networks it did not', () => {
    const { graph, hosts, random } = graphWithHosts('aws');
    const host = first(hosts);
    const extra = createDockerNetwork(host, random);
    host.dockerNetworks.push(extra);
    const a = app('a');
    const b = app('b');
    graph.nodes.push(a, b);
    placeService(graph, a.id, host.id);
    placeService(graph, b.id, host.id);
    if (!a.placement) throw new Error('placement expected');
    a.placement.dockerNetworkIds.push(extra.id);

    const addresses = containerAddresses(graph);
    expect(addresses.get(a.id)?.map((x) => x.ip)).toEqual(['172.18.0.2', '172.19.0.2']);
    expect(addresses.get(b.id)?.map((x) => x.ip)).toEqual(['172.18.0.3']);
  });

  it('gives a placed service with no Docker network an empty list', () => {
    const { graph, hosts } = graphWithHosts('aws');
    const a = app('a');
    graph.nodes.push(a);
    placeService(graph, a.id, first(hosts).id);
    if (!a.placement) throw new Error('placement expected');
    a.placement.dockerNetworkIds = [];
    expect(containerAddresses(graph).get(a.id)).toEqual([]);
  });

  it('is deterministic', () => {
    const { graph, hosts } = graphWithHosts('aws');
    graph.nodes.push(app('a'), app('b'));
    for (const node of graph.nodes) placeService(graph, node.id, first(hosts).id);
    expect(containerAddresses(graph)).toEqual(containerAddresses(structuredClone(graph)));
  });
});

describe('fqdnOf / hostByPublicIp', () => {
  it('expands @ to the domain and prefixes other names', () => {
    const z = zone('example.com', []);
    expect(fqdnOf(z, record('@', 'A', '1.1.1.1'))).toBe('example.com');
    expect(fqdnOf(z, record('api', 'A', '1.1.1.1'))).toBe('api.example.com');
    expect(fqdnOf(z, record('*.preview', 'A', '1.1.1.1'))).toBe('*.preview.example.com');
  });
  it('finds a host by its public IP', () => {
    const { graph, hosts } = graphWithHosts('aws', 'home');
    expect(hostByPublicIp(graph, first(hosts).publicIp ?? '')).toBe(first(hosts));
    expect(hostByPublicIp(graph, '203.0.113.99')).toBeNull();
  });
});

describe('resolveDnsName', () => {
  it('resolves a direct A record', () => {
    const a = record('api', 'A', '203.0.113.2');
    const result = resolveDnsName(withZones(zone('example.com', [a])), 'api.example.com');
    expect(result).toEqual({
      fqdn: 'api.example.com',
      steps: [{ fqdn: 'api.example.com', zoneId: 'zone-example.com', record: a }],
      addresses: ['203.0.113.2'],
      proxied: false,
      problem: null,
    });
  });

  it('resolves the apex and is case- and trailing-dot-insensitive', () => {
    const graph = withZones(zone('example.com', [record('@', 'A', '203.0.113.2')]));
    expect(resolveDnsName(graph, 'Example.COM.').addresses).toEqual(['203.0.113.2']);
  });

  it('returns every A record of a name and marks proxied', () => {
    const graph = withZones(
      zone(
        'example.com',
        [record('api', 'A', '203.0.113.2', { proxied: true }), record('api', 'A', '203.0.113.3')],
        'cloudflare',
      ),
    );
    const result = resolveDnsName(graph, 'api.example.com');
    expect(result.addresses).toEqual(['203.0.113.2', '203.0.113.3']);
    expect(result.proxied).toBe(true);
  });

  it('follows a CNAME chain across two zones', () => {
    const graph = withZones(
      zone('example.com', [record('www', 'CNAME', 'app.example.net')]),
      zone('example.net', [
        record('app', 'CNAME', 'origin.example.net.'),
        record('origin', 'A', '203.0.113.2'),
      ]),
    );
    const result = resolveDnsName(graph, 'www.example.com');
    expect(result.steps.map((s) => [s.fqdn, s.zoneId])).toEqual([
      ['www.example.com', 'zone-example.com'],
      ['app.example.net', 'zone-example.net'],
      ['origin.example.net', 'zone-example.net'],
    ]);
    expect(result.addresses).toEqual(['203.0.113.2']);
    expect(result.problem).toBeNull();
  });

  it('reports proxied when any step is proxied', () => {
    const graph = withZones(
      zone(
        'example.com',
        [
          record('www', 'CNAME', 'api.example.com', { proxied: true }),
          record('api', 'A', '1.1.1.1'),
        ],
        'cloudflare',
      ),
    );
    expect(resolveDnsName(graph, 'www.example.com').proxied).toBe(true);
  });

  it('prefers an exact record to a wildcard, and the closest wildcard to a farther one', () => {
    const graph = withZones(
      zone('example.com', [
        record('*', 'A', '10.0.0.1'),
        record('*.preview', 'A', '10.0.0.2'),
        record('api', 'A', '10.0.0.3'),
      ]),
    );
    const addr = (name: string): string[] => resolveDnsName(graph, name).addresses;
    expect(addr('api.example.com')).toEqual(['10.0.0.3']);
    expect(addr('pr-7.preview.example.com')).toEqual(['10.0.0.2']);
    expect(addr('a.b.preview.example.com')).toEqual(['10.0.0.2']);
    expect(addr('other.example.com')).toEqual(['10.0.0.1']);
    expect(addr('x.y.example.com')).toEqual(['10.0.0.1']);
  });

  it('does not let a wildcard answer for the apex', () => {
    const graph = withZones(zone('example.com', [record('*', 'A', '10.0.0.1')]));
    expect(resolveDnsName(graph, 'example.com').problem).toEqual({ kind: 'nxdomain' });
  });

  it('reports nxdomain for a missing record and for a missing zone', () => {
    const graph = withZones(zone('example.com', [record('api', 'A', '1.1.1.1')]));
    expect(resolveDnsName(graph, 'nope.example.com')).toMatchObject({
      steps: [],
      addresses: [],
      problem: { kind: 'nxdomain' },
    });
    expect(resolveDnsName(graph, 'api.other.org').problem).toEqual({ kind: 'nxdomain' });
    expect(resolveDnsName(graph, 'notexample.com').problem).toEqual({ kind: 'nxdomain' });
  });

  it('reports nxdomain when a CNAME points at a missing name inside our zones', () => {
    const graph = withZones(zone('example.com', [record('www', 'CNAME', 'gone.example.com')]));
    const result = resolveDnsName(graph, 'www.example.com');
    expect(result.problem).toEqual({ kind: 'nxdomain' });
    expect(result.steps).toHaveLength(1);
  });

  it('picks the longest matching zone', () => {
    const graph = withZones(
      zone('example.com', [record('api.eu', 'A', '1.1.1.1')]),
      zone('eu.example.com', [record('api', 'A', '2.2.2.2')]),
    );
    expect(resolveDnsName(graph, 'api.eu.example.com').addresses).toEqual(['2.2.2.2']);
  });

  it('detects a CNAME loop and reports the chain', () => {
    const graph = withZones(
      zone('example.com', [
        record('a', 'CNAME', 'b.example.com'),
        record('b', 'CNAME', 'a.example.com'),
      ]),
    );
    const result = resolveDnsName(graph, 'a.example.com');
    expect(result.problem).toEqual({
      kind: 'cname-loop',
      chain: ['a.example.com', 'b.example.com', 'a.example.com'],
    });
    expect(result.steps).toHaveLength(2);
  });

  it('detects a CNAME that points at itself', () => {
    const graph = withZones(zone('example.com', [record('a', 'CNAME', 'a.example.com')]));
    expect(resolveDnsName(graph, 'a.example.com').problem).toMatchObject({ kind: 'cname-loop' });
  });

  it('stops a chain longer than eight hops', () => {
    const records = Array.from({ length: 12 }, (_, i) =>
      record(`h${String(i)}`, 'CNAME', `h${String(i + 1)}.example.com`),
    );
    const graph = withZones(zone('example.com', [...records, record('h12', 'A', '1.1.1.1')]));
    expect(resolveDnsName(graph, 'h0.example.com').problem).toMatchObject({ kind: 'cname-loop' });
    expect(resolveDnsName(graph, 'h6.example.com').addresses).toEqual(['1.1.1.1']);
  });

  it('reports a CNAME that leaves the project as external', () => {
    const graph = withZones(zone('example.com', [record('www', 'CNAME', 'shops.myshopify.com')]));
    const result = resolveDnsName(graph, 'www.example.com');
    expect(result.problem).toEqual({ kind: 'external', target: 'shops.myshopify.com' });
    expect(result.steps).toHaveLength(1);
    expect(result.addresses).toEqual([]);
  });

  it('ignores AAAA and TXT records', () => {
    const graph = withZones(
      zone('example.com', [record('api', 'TXT', 'hello'), record('api', 'AAAA', '::1')]),
    );
    expect(resolveDnsName(graph, 'api.example.com').problem).toEqual({ kind: 'nxdomain' });
  });
});
