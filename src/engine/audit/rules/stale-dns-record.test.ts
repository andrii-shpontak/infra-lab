import { describe, expect, it } from 'vitest';
import { defaultCloudflareSettings } from '../../model/defaults';
import type { InfraGraph } from '../../model/types';
import { findingsOf, first, graphWithHosts } from '../../testing';
import { staleDnsRecord } from './stale-dns-record';

const withRecord = (graph: InfraGraph, value: string): void => {
  graph.dnsZones.push({
    id: 'z',
    domain: 'example.com',
    provider: 'cloudflare',
    cloudflare: defaultCloudflareSettings(),
    records: [{ id: 'r', name: 'api', type: 'A', value, ttl: 300, proxied: false }],
  });
};

describe('stale-dns-record', () => {
  it('flags an A record that points at an IP no server has', () => {
    const { graph } = graphWithHosts('hetzner');
    withRecord(graph, '203.0.113.99');
    expect(findingsOf(staleDnsRecord, graph).map((f) => f.message)).toEqual([
      'api.example.com points at 203.0.113.99, which no server in this project has.',
    ]);
  });

  it('stays quiet when a server owns the address', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    withRecord(graph, first(hosts).publicIp ?? '');
    expect(findingsOf(staleDnsRecord, graph)).toEqual([]);
  });
});
