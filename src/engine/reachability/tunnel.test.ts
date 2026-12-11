import { describe, expect, it } from 'vitest';
import { createDnsZone } from '../graph/factories';
import type { InfraGraph, ProxyNode } from '../model/types';
import { allowIn, app, deploy, first, fromInternet, graphWithHosts, proxy } from '../testing';
import { suggestTargets } from './suggest';
import { trace } from './trace';
import type { TraceResult } from './types';

interface Tunnel {
  graph: InfraGraph;
  connector: ProxyNode;
  host: InfraGraph['hosts'][number];
}

/** A server whose cloud firewall allows nothing in, running cloudflared and an app behind it. */
function tunnelSetup(): Tunnel {
  const { graph, hosts, random } = graphWithHosts('hetzner');
  const host = first(hosts);
  host.cloudFirewall.enabled = true;
  const hello = app('hello');
  const connector = proxy(
    'cloudflared',
    [{ host: 'app.example.com', target: hello }],
    'cloudflared',
  );
  deploy(graph, connector, host);
  deploy(graph, hello, host);
  const zone = createDnsZone('cloudflare', graph, random);
  zone.records.push({
    id: 'r',
    name: 'app',
    type: 'CNAME',
    value: `${connector.id}.cfargotunnel.com`,
    ttl: 1,
    proxied: true,
  });
  graph.dnsZones.push(zone);
  return { graph, connector, host };
}

const layers = (result: TraceResult): string[] => result.hops.map((hop) => hop.layer);

describe('Cloudflare Tunnel', () => {
  it('reaches the app through the tunnel with every inbound port closed', () => {
    const { graph, host } = tunnelSetup();
    expect(host.cloudFirewall.inbound).toEqual([]);
    const result = trace(graph, fromInternet('https://app.example.com'));
    expect(result.outcome).toMatchObject({ kind: 'reached' });
    expect(layers(result)).toEqual([
      'client',
      'dns',
      'cdn',
      'tunnel',
      'proxy',
      'docker-dns',
      'container',
    ]);
    const tunnel = result.hops.find((hop) => hop.layer === 'tunnel');
    expect(tunnel).toMatchObject({
      status: 'pass',
      title: 'Through the outbound tunnel from cloudflared on hetzner: no inbound port is opened',
    });
  });

  it('never looks at the cloud firewall, ufw or published ports', () => {
    const { graph, host } = tunnelSetup();
    host.hostFirewall.enabled = true;
    const result = trace(graph, fromInternet('https://app.example.com'));
    expect(layers(result)).not.toContain('cloud-firewall');
    expect(layers(result)).not.toContain('host-firewall');
    expect(layers(result)).not.toContain('docker-publish');
  });

  it('the origin address stays blocked while the tunnel works', () => {
    const { graph, host } = tunnelSetup();
    for (const scheme of ['https', 'http']) {
      const result = trace(graph, fromInternet(`${scheme}://${host.publicIp ?? ''}/`));
      expect(result.outcome.kind).toBe('blocked');
      expect(result.hops.at(-1)?.layer).toBe('cloud-firewall');
    }
  });

  it('keeps SSH from the laptop working through its own rule', () => {
    const { graph, host } = tunnelSetup();
    allowIn(host, 22, '192.0.2.10/32');
    const result = trace(graph, {
      source: { kind: 'laptop', ip: '192.0.2.10' },
      target: `ssh root@${host.publicIp ?? ''}`,
    });
    expect(result.outcome).toMatchObject({ kind: 'reached', target: { type: 'host' } });
  });

  it('does not bypass Cloudflare settings: a WAF rule still blocks at the edge', () => {
    const { graph } = tunnelSetup();
    graph.dnsZones[0]?.cloudflare?.wafRules.push({
      id: 'w',
      description: 'No admin',
      pathPrefix: '/admin',
      sourceCidr: '',
      action: 'block',
    });
    const result = trace(graph, fromInternet('https://app.example.com/admin'));
    expect(result.outcome).toMatchObject({ kind: 'blocked' });
    expect(layers(result)).not.toContain('tunnel');
  });

  it('serves a Flexible zone without a redirect loop: the tunnel is always encrypted', () => {
    const { graph } = tunnelSetup();
    const settings = graph.dnsZones[0]?.cloudflare;
    if (settings === null || settings === undefined) throw new Error('settings expected');
    settings.sslMode = 'flexible';
    expect(trace(graph, fromInternet('https://app.example.com')).outcome.kind).toBe('reached');
  });

  it('fails with Error 1033 when cloudflared is not deployed', () => {
    const { graph, connector } = tunnelSetup();
    connector.placement = null;
    const result = trace(graph, fromInternet('https://app.example.com'));
    expect(result.outcome).toEqual({ kind: 'blocked', symptom: 'Error 1033: Argo Tunnel error' });
    expect(result.hops.at(-1)?.layer).toBe('tunnel');
  });

  it('fails with Error 1033 for a tunnel id that no cloudflared owns', () => {
    const { graph } = tunnelSetup();
    const record = graph.dnsZones[0]?.records[0];
    if (record === undefined) throw new Error('record expected');
    record.value = 'unknown.cfargotunnel.com';
    const result = trace(graph, fromInternet('https://app.example.com'));
    expect(result.outcome).toMatchObject({
      kind: 'blocked',
      symptom: 'Error 1033: Argo Tunnel error',
    });
  });

  it('a grey-cloud record to a tunnel resolves to nothing routable', () => {
    const { graph } = tunnelSetup();
    const record = graph.dnsZones[0]?.records[0];
    if (record === undefined) throw new Error('record expected');
    record.proxied = false;
    const result = trace(graph, fromInternet('https://app.example.com'));
    expect(result.outcome.kind).toBe('blocked');
    expect(result.hops.at(-1)).toMatchObject({ layer: 'dns', status: 'fail' });
    expect(result.hops.at(-1)?.title).toContain('not proxied');
  });

  it('answers a name without an ingress rule like the catch-all rule of cloudflared', () => {
    const { graph } = tunnelSetup();
    graph.dnsZones[0]?.records.push({
      id: 'r2',
      name: 'other',
      type: 'CNAME',
      value: `${graph.nodes[0]?.id ?? ''}.cfargotunnel.com`,
      ttl: 1,
      proxied: true,
    });
    const result = trace(graph, fromInternet('https://other.example.com'));
    expect(result.outcome).toEqual({
      kind: 'blocked',
      symptom: 'HTTP/1.1 404 Not Found from the catch-all ingress rule',
    });
  });

  it('suggests the hostnames of the ingress rules', () => {
    const { graph } = tunnelSetup();
    const targets = suggestTargets(graph, { kind: 'internet' }).map(
      (suggestion) => suggestion.target,
    );
    expect(targets).toContain('https://app.example.com');
  });
});
