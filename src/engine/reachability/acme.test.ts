import { describe, expect, it } from 'vitest';
import { createHost } from '../graph/factories';
import type { Host, InfraGraph, ProxyEngine } from '../model/types';
import { allowIn, app, deploy, first, fromInternet, graphWithHosts, proxy, pub } from '../testing';
import { acmeProblem } from './acme';
import { trace } from './trace';

const HOST_NAME = 'shop.example.com';

function stack(engine: ProxyEngine, publish = [pub(80), pub(443)]) {
  const { graph, hosts, random } = graphWithHosts('hetzner');
  const host = first(hosts);
  const shop = app('shop');
  const edge = proxy('edge', [{ host: HOST_NAME, target: shop }], engine);
  edge.tls = 'auto';
  deploy(graph, edge, host, publish);
  deploy(graph, shop, host);
  return { graph, host, edge, random };
}

function dns(graph: InfraGraph, value: string, proxied = false): void {
  graph.dnsZones.push({
    id: 'zone',
    domain: 'example.com',
    provider: 'route53',
    cloudflare: null,
    records: [{ id: 'r', name: 'shop', type: 'A', value, ttl: 300, proxied }],
  });
}

const ipOf = (host: Host): string => host.publicIp ?? '';

describe('acmeProblem', () => {
  it('is null when port 80 reaches the proxy', () => {
    const { graph, host, edge } = stack('nginx');
    dns(graph, ipOf(host));
    expect(acmeProblem(graph, edge, HOST_NAME)).toBeNull();
  });

  it('reports NXDOMAIN when no record exists', () => {
    const { graph, edge } = stack('nginx');
    const problem = acmeProblem(graph, edge, HOST_NAME);
    expect(problem?.error).toBe(
      `urn:ietf:params:acme:error:dns :: DNS problem: NXDOMAIN looking up A for ${HOST_NAME} - check that a DNS record exists for this domain`,
    );
    expect(problem?.challenge).toBe('HTTP-01');
  });

  it('reports a timeout when the record points at an address nobody in the project owns', () => {
    const { graph, edge } = stack('nginx');
    dns(graph, '198.51.100.77');
    const problem = acmeProblem(graph, edge, HOST_NAME);
    expect(problem?.error).toBe(
      'urn:ietf:params:acme:error:connection :: 198.51.100.77: Timeout during connect (likely firewall problem)',
    );
    expect(problem?.fix).toContain('Point the DNS record');
  });

  it('reports a timeout when the cloud firewall drops port 80, and names the fix', () => {
    const { graph, host, edge } = stack('nginx');
    dns(graph, ipOf(host));
    host.cloudFirewall.enabled = true;
    allowIn(host, 443);
    const problem = acmeProblem(graph, edge, HOST_NAME);
    expect(problem?.error).toContain('Timeout during connect');
    expect(problem?.fix).toContain('80');
  });

  it('reports a refusal when nothing publishes port 80', () => {
    const { graph, host, edge } = stack('nginx', [pub(443)]);
    dns(graph, ipOf(host));
    expect(acmeProblem(graph, edge, HOST_NAME)?.error).toBe(
      `urn:ietf:params:acme:error:connection :: ${ipOf(host)}: Connection refused`,
    );
  });

  it('reports an unauthorized answer when the name leads to another service', () => {
    const { graph, random, edge } = stack('nginx');
    const other = createHost('hetzner', graph, random);
    graph.hosts.push(other);
    const stranger = app('stranger');
    stranger.listen = [{ address: '0.0.0.0', port: 80, protocol: 'http' }];
    deploy(graph, stranger, other, [pub(80)]);
    dns(graph, ipOf(other));
    expect(acmeProblem(graph, edge, HOST_NAME)?.error).toContain(
      `urn:ietf:params:acme:error:unauthorized :: ${ipOf(other)}: Invalid response from http://${HOST_NAME}/.well-known/acme-challenge/`,
    );
  });

  it('lets Caddy fall back to TLS-ALPN-01 on 443, but not nginx or Traefik', () => {
    for (const [engine, expected] of [
      ['caddy', false],
      ['nginx', true],
      ['traefik', true],
    ] as const) {
      const { graph, host, edge } = stack(engine);
      dns(graph, ipOf(host));
      host.cloudFirewall.enabled = true;
      allowIn(host, 443);
      expect(acmeProblem(graph, edge, HOST_NAME) !== null).toBe(expected);
    }
  });

  it('names both challenges when Caddy fails them both', () => {
    const { graph, edge } = stack('caddy');
    expect(acmeProblem(graph, edge, HOST_NAME)?.challenge).toBe('HTTP-01 and TLS-ALPN-01');
  });

  it('skips records proxied by Cloudflare, other TLS modes, IP targets and catch-all routes', () => {
    const proxied = stack('nginx');
    dns(proxied.graph, ipOf(proxied.host), true);
    expect(acmeProblem(proxied.graph, proxied.edge, HOST_NAME)).toBeNull();

    const internal = stack('nginx');
    internal.edge.tls = 'internal';
    expect(acmeProblem(internal.graph, internal.edge, HOST_NAME)).toBeNull();

    const plain = stack('nginx');
    expect(acmeProblem(plain.graph, plain.edge, '203.0.113.9')).toBeNull();
    expect(acmeProblem(plain.graph, plain.edge, 'other.example.com')).toBeNull();
  });

  it('caches the answer per graph snapshot', () => {
    const { graph, edge } = stack('nginx');
    expect(acmeProblem(graph, edge, HOST_NAME)).toBe(acmeProblem(graph, edge, HOST_NAME));
  });
});

describe('trace with tls: auto', () => {
  it('blocks a direct https request with the engine-specific symptom', () => {
    for (const [engine, symptom] of [
      [
        'nginx',
        `nginx: [emerg] cannot load certificate "/etc/letsencrypt/live/${HOST_NAME}/fullchain.pem"`,
      ],
      [
        'traefik',
        'curl: (60) SSL certificate problem: self-signed certificate (TRAEFIK DEFAULT CERT)',
      ],
    ] as const) {
      const { graph, host } = stack(engine);
      dns(graph, ipOf(host));
      host.cloudFirewall.enabled = true;
      allowIn(host, 443);
      const result = trace(graph, fromInternet(`https://${HOST_NAME}`));
      const hop = result.hops.at(-1);
      expect(result.outcome).toEqual({ kind: 'blocked', symptom });
      expect(hop?.layer).toBe('proxy');
      expect(hop?.title).toBe(
        `edge has no certificate for ${HOST_NAME}: Let's Encrypt could not validate it`,
      );
      expect(hop?.detail).toContain('Timeout during connect');
      expect(hop?.fix).not.toBeNull();
      expect(hop?.docsUrl).toBe('https://letsencrypt.org/docs/challenge-types/');
    }
  });

  it('lets Caddy through on 443 even when 80 is closed', () => {
    const { graph, host } = stack('caddy');
    dns(graph, ipOf(host));
    host.cloudFirewall.enabled = true;
    allowIn(host, 443);
    expect(trace(graph, fromInternet(`https://${HOST_NAME}`)).outcome.kind).toBe('reached');
  });

  it('issues the certificate once port 80 is open', () => {
    const { graph, host } = stack('nginx');
    dns(graph, ipOf(host));
    expect(trace(graph, fromInternet(`https://${HOST_NAME}`)).outcome.kind).toBe('reached');
  });

  it('does not check the certificate behind Cloudflare', () => {
    const { graph, host } = stack('nginx');
    dns(graph, ipOf(host), true);
    host.cloudFirewall.enabled = true;
    allowIn(host, 443);
    expect(trace(graph, fromInternet(`https://${HOST_NAME}`)).outcome.kind).not.toBe('blocked');
  });

  it('answers an acme probe at the first proxy, whatever its routes say', () => {
    const { graph, host, edge } = stack('nginx');
    dns(graph, ipOf(host));
    edge.routes = [];
    const result = trace(graph, {
      ...fromInternet(`http://${HOST_NAME}/.well-known/acme-challenge/probe`),
      purpose: 'acme',
    });
    expect(result.outcome).toEqual({ kind: 'reached', target: { type: 'service', id: edge.id } });
  });
});
