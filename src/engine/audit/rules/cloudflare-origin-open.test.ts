import { describe, expect, it } from 'vitest';
import { createDnsZone } from '../../graph/factories';
import { CLOUDFLARE_IPV4_RANGES } from '../../net/cloudflare';
import { allowIn, app, deploy, findingsOf, first, graphWithHosts, proxy, pub } from '../../testing';
import { cloudflareOriginOpen } from './cloudflare-origin-open';

function proxied() {
  const { graph, hosts, random } = graphWithHosts('hetzner');
  const host = first(hosts);
  host.cloudFirewall.enabled = true;
  allowIn(host, 443);
  const hello = app('hello');
  deploy(graph, proxy('edge', [{ host: 'app.example.com', target: hello }]), host, [
    pub(80),
    pub(443),
  ]);
  deploy(graph, hello, host);
  const zone = createDnsZone('cloudflare', graph, random);
  zone.records.push({
    id: 'a',
    name: 'app',
    type: 'A',
    value: host.publicIp ?? '',
    ttl: 1,
    proxied: true,
  });
  graph.dnsZones.push(zone);
  return { graph, host };
}

describe('cloudflare-origin-open', () => {
  it('flags a proxied name whose server answers directly on its address', () => {
    const { graph } = proxied();
    const [finding] = findingsOf(cloudflareOriginOpen, graph);
    expect(finding).toMatchObject({
      severity: 'warning',
      trace: { target: 'https://203.0.113.2/' },
    });
    expect(finding?.message).toContain(
      'app.example.com is proxied by Cloudflare, but hetzner still answers',
    );
  });

  it('stays quiet once the origin accepts Cloudflare ranges only', () => {
    const { graph, host } = proxied();
    host.cloudFirewall.inbound = [];
    for (const range of CLOUDFLARE_IPV4_RANGES) allowIn(host, 443, range);
    expect(findingsOf(cloudflareOriginOpen, graph)).toEqual([]);
  });

  it('ignores records that are not proxied', () => {
    const { graph } = proxied();
    const record = graph.dnsZones[0]?.records[0];
    if (record !== undefined) record.proxied = false;
    expect(findingsOf(cloudflareOriginOpen, graph)).toEqual([]);
  });

  it('flags plain HTTP on port 80 as well when only that port is open', () => {
    const { graph, host } = proxied();
    host.cloudFirewall.inbound = [];
    allowIn(host, 80);
    expect(findingsOf(cloudflareOriginOpen, graph)[0]?.trace?.target).toBe('http://203.0.113.2/');
  });
});
