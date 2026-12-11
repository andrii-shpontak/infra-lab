import { describe, expect, it } from 'vitest';
import { createDnsZone } from '../../graph/factories';
import { findingsOf, graphWithHosts } from '../../testing';
import { cloudflareFlexible } from './cloudflare-flexible';

function zoneWith(mode: 'flexible' | 'full', value = '203.0.113.2') {
  const { graph, random } = graphWithHosts('hetzner');
  const zone = createDnsZone('cloudflare', graph, random);
  if (zone.cloudflare === null) throw new Error('settings expected');
  zone.cloudflare.sslMode = mode;
  zone.records.push(
    { id: 'a', name: 'app', type: 'A', value, ttl: 1, proxied: true },
    { id: 'b', name: 'grey', type: 'A', value, ttl: 1, proxied: false },
  );
  graph.dnsZones.push(zone);
  return graph;
}

describe('cloudflare-flexible', () => {
  it('flags each proxied record of a Flexible zone, and only those', () => {
    const findings = findingsOf(cloudflareFlexible, zoneWith('flexible'));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      severity: 'warning',
      message:
        'app.example.com is proxied in a zone set to Flexible: traffic from Cloudflare to the origin travels in clear text.',
    });
    expect(findings[0]?.fix).toContain('Full (strict)');
  });

  it('stays quiet in Full and Full (strict) zones', () => {
    expect(findingsOf(cloudflareFlexible, zoneWith('full'))).toEqual([]);
  });

  it('ignores a tunnel record: the tunnel has its own encryption', () => {
    const graph = zoneWith('flexible', '203.0.113.2');
    const record = graph.dnsZones[0]?.records[0];
    if (record === undefined) throw new Error('record expected');
    Object.assign(record, { type: 'CNAME', value: 'abc.cfargotunnel.com' });
    expect(findingsOf(cloudflareFlexible, graph)).toEqual([]);
  });
});
