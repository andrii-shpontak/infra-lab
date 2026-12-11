import { describe, expect, it } from 'vitest';
import { createDnsZone } from '../graph/factories';
import type {
  CloudflareSettings,
  DnsZone,
  InfraGraph,
  OriginTls,
  ProxyEngine,
} from '../model/types';
import { CLOUDFLARE_IPV4_RANGES } from '../net/cloudflare';
import { allowIn, app, deploy, first, fromInternet, graphWithHosts, proxy, pub } from '../testing';
import { trace } from './trace';
import type { TraceRequest, TraceResult } from './types';

interface Setup {
  graph: InfraGraph;
  zone: DnsZone;
  settings: CloudflareSettings;
}

/** `app.example.com` proxied by Cloudflare to a proxy that serves a `hello` app on one Hetzner server. */
function setup(
  options: {
    engine?: ProxyEngine;
    tls?: OriginTls;
    ports?: number[];
    mode?: CloudflareSettings['sslMode'];
  } = {},
): Setup {
  const { graph, hosts, random } = graphWithHosts('hetzner');
  const host = first(hosts);
  const hello = app('hello');
  const edge = proxy(
    'edge',
    [{ host: 'app.example.com', target: hello }],
    options.engine ?? 'caddy',
  );
  if (options.tls !== undefined) edge.tls = options.tls;
  deploy(
    graph,
    edge,
    host,
    (options.ports ?? [80, 443]).map((port) => pub(port)),
  );
  deploy(graph, hello, host);
  const zone = createDnsZone('cloudflare', graph, random);
  zone.records.push({
    id: 'r1',
    name: 'app',
    type: 'A',
    value: host.publicIp ?? '',
    ttl: 1,
    proxied: true,
  });
  graph.dnsZones.push(zone);
  const settings = zone.cloudflare;
  if (settings === null) throw new Error('settings expected');
  if (options.mode !== undefined) settings.sslMode = options.mode;
  return { graph, zone, settings };
}

const get = (graph: InfraGraph, target: string): TraceResult => trace(graph, fromInternet(target));

const symptomOf = (result: TraceResult): string =>
  result.outcome.kind === 'blocked' ? result.outcome.symptom : result.outcome.kind;

const failure = (result: TraceResult): string =>
  result.hops.find((hop) => hop.status === 'fail')?.title ?? '';

const edgeHop = (result: TraceResult): string =>
  result.hops.find((hop) => hop.layer === 'cdn' && hop.title.startsWith('Cloudflare edge'))
    ?.title ?? '';

describe('Cloudflare SSL/TLS modes', () => {
  it('defaults to Full: HTTPS on 443 to the origin', () => {
    const { graph } = setup();
    const result = get(graph, 'https://app.example.com');
    expect(result.outcome.kind).toBe('reached');
    expect(edgeHop(result)).toBe('Cloudflare edge → origin 203.0.113.2 over HTTPS :443');
  });

  it('Flexible connects to the origin over HTTP on port 80', () => {
    const { graph } = setup({ mode: 'flexible', tls: 'off' });
    const result = get(graph, 'https://app.example.com');
    expect(edgeHop(result)).toBe('Cloudflare edge → origin 203.0.113.2 over HTTP :80');
    expect(result.outcome.kind).toBe('reached');
  });

  it('Flexible with a Caddy site that redirects HTTP to HTTPS is an endless redirect loop', () => {
    const { graph } = setup({ mode: 'flexible' });
    const result = get(graph, 'https://app.example.com');
    expect(symptomOf(result)).toContain('ERR_TOO_MANY_REDIRECTS');
    expect(failure(result)).toContain('redirects http://app.example.com to https://');
    const hop = result.hops.find((candidate) => candidate.status === 'fail');
    expect(hop?.detail).toContain('Flexible');
    expect(hop?.fix).toContain('Full (strict)');
  });

  it('Flexible works against a proxy that answers on plain HTTP', () => {
    const { graph } = setup({ mode: 'flexible', engine: 'nginx' });
    expect(get(graph, 'https://app.example.com').outcome.kind).toBe('reached');
  });

  it('Full needs something on 443: nothing there is Error 521', () => {
    const { graph } = setup({ ports: [80] });
    const result = get(graph, 'https://app.example.com');
    expect(symptomOf(result)).toBe('Error 521: Web server is down');
  });

  it('a firewall that drops Cloudflare is Error 522', () => {
    const { graph } = setup();
    const [host] = graph.hosts;
    if (host === undefined) throw new Error('host expected');
    host.cloudFirewall.enabled = true;
    allowIn(host, 22);
    expect(symptomOf(get(graph, 'https://app.example.com'))).toBe(
      'Error 522: Connection timed out',
    );
  });

  it('Full with an origin that has no TLS on 443 is Error 525', () => {
    const { graph } = setup({ engine: 'nginx' });
    const result = get(graph, 'https://app.example.com');
    expect(symptomOf(result)).toBe('Error 525: SSL handshake failed');
    expect(failure(result)).toContain('serves no TLS');
  });

  it('Full accepts a self-signed origin but warns; Full (strict) rejects it with Error 526', () => {
    const full = setup({ tls: 'internal' });
    const accepted = get(full.graph, 'https://app.example.com');
    expect(accepted.outcome.kind).toBe('reached');
    expect(
      accepted.hops.some((hop) => hop.status === 'warn' && hop.title.includes('self-signed')),
    ).toBe(true);

    const strict = setup({ tls: 'internal', mode: 'strict' });
    const result = get(strict.graph, 'https://app.example.com');
    expect(symptomOf(result)).toBe('Error 526: Invalid SSL certificate');
  });

  it('Full (strict) accepts a Cloudflare Origin CA or a public certificate', () => {
    expect(
      get(setup({ tls: 'origin-ca', mode: 'strict' }).graph, 'https://app.example.com').outcome
        .kind,
    ).toBe('reached');
    expect(
      get(setup({ tls: 'auto', mode: 'strict' }).graph, 'https://app.example.com').outcome.kind,
    ).toBe('reached');
  });

  it('an Origin CA certificate is trusted by Cloudflare only: a direct client gets a warning', () => {
    const { graph, zone } = setup({ tls: 'origin-ca', mode: 'strict' });
    const record = zone.records[0];
    if (record === undefined) throw new Error('record expected');
    record.proxied = false;
    const result = get(graph, 'https://app.example.com');
    const warning = result.hops.find((hop) => hop.status === 'warn');
    expect(warning?.detail).toContain('SSL certificate problem');
    expect(result.outcome.kind).toBe('reached');
  });

  it('Off redirects https:// to http:// at the edge, then plain HTTP goes to the origin over port 80', () => {
    const { graph } = setup({ mode: 'off', tls: 'off', engine: 'nginx' });
    const secure = get(graph, 'https://app.example.com');
    const redirect = secure.hops.find(
      (hop) => hop.title === 'SSL/TLS mode Off answers 301 to http://',
    );
    expect(redirect?.status).toBe('warn');
    expect(redirect?.docsUrl).toBe(
      'https://developers.cloudflare.com/ssl/origin-configuration/ssl-modes/off/',
    );
    expect(secure.outcome.kind).toBe('reached');
    expect(edgeHop(secure)).toBe('Cloudflare edge → origin 203.0.113.2 over HTTP :80');
    const plain = get(graph, 'http://app.example.com');
    expect(plain.outcome.kind).toBe('reached');
    expect(plain.hops.some((hop) => hop.title.includes('301'))).toBe(false);
    expect(edgeHop(plain)).toBe('Cloudflare edge → origin 203.0.113.2 over HTTP :80');
  });

  it('Cloudflare gives the origin the client address of its own ranges only', () => {
    const { graph } = setup();
    const [host] = graph.hosts;
    if (host === undefined) throw new Error('host expected');
    host.cloudFirewall.enabled = true;
    for (const range of CLOUDFLARE_IPV4_RANGES) allowIn(host, 443, range);
    expect(get(graph, 'https://app.example.com').outcome.kind).toBe('reached');
  });
});

describe('Always Use HTTPS', () => {
  it('answers http:// with a 301 at the edge and continues as https', () => {
    const { graph, settings } = setup();
    settings.alwaysUseHttps = true;
    const result = get(graph, 'http://app.example.com');
    const redirect = result.hops.find((hop) => hop.title.startsWith('Always Use HTTPS'));
    expect(redirect).toMatchObject({ layer: 'cdn', status: 'warn' });
    expect(edgeHop(result)).toBe('Cloudflare edge → origin 203.0.113.2 over HTTPS :443');
    expect(result.outcome.kind).toBe('reached');
  });

  it('is off by default: http:// is passed to the origin as it is', () => {
    const { graph } = setup({ ports: [80, 443] });
    const result = get(graph, 'http://app.example.com');
    expect(result.hops.some((hop) => hop.title.startsWith('Always Use HTTPS'))).toBe(false);
    expect(edgeHop(result)).toBe('Cloudflare edge → origin 203.0.113.2 over HTTP :80');
  });

  it('is combined with Flexible into the same redirect loop only when the origin redirects', () => {
    const { graph, settings } = setup({ mode: 'flexible', engine: 'nginx' });
    settings.alwaysUseHttps = true;
    expect(get(graph, 'http://app.example.com').outcome.kind).toBe('reached');
  });
});

describe('Cloudflare WAF', () => {
  const block = (
    settings: CloudflareSettings,
    overrides: Partial<CloudflareSettings['wafRules'][number]> = {},
  ): void => {
    settings.wafRules.push({
      id: 'w1',
      description: 'Block admin',
      pathPrefix: '/admin',
      sourceCidr: '',
      action: 'block',
      ...overrides,
    });
  };

  it('blocks before the origin: the client sees 403 and no hop after Cloudflare exists', () => {
    const { graph, settings } = setup();
    block(settings);
    const result = get(graph, 'https://app.example.com/admin/users');
    expect(symptomOf(result)).toContain('403 Forbidden');
    expect(result.hops.at(-1)).toMatchObject({ layer: 'cdn', status: 'fail' });
    expect(result.hops.map((hop) => hop.layer)).not.toContain('routing');
    expect(result.hops.map((hop) => hop.layer)).not.toContain('proxy');
  });

  it('leaves other paths alone', () => {
    const { graph, settings } = setup();
    block(settings);
    expect(get(graph, 'https://app.example.com/').outcome.kind).toBe('reached');
  });

  it('matches a laptop by its address and the open internet only by a rule covering everyone', () => {
    const { graph, settings } = setup();
    block(settings, { sourceCidr: '192.0.2.0/24' });
    const laptop = (ip: string): TraceRequest => ({
      source: { kind: 'laptop', ip },
      target: 'https://app.example.com/admin',
    });
    expect(trace(graph, laptop('192.0.2.10')).outcome.kind).toBe('blocked');
    expect(trace(graph, laptop('198.51.100.7')).outcome.kind).toBe('reached');
    expect(get(graph, 'https://app.example.com/admin').outcome.kind).toBe('reached');
    const [rule] = settings.wafRules;
    if (rule === undefined) throw new Error('rule expected');
    rule.sourceCidr = '0.0.0.0/0';
    expect(get(graph, 'https://app.example.com/admin').outcome.kind).toBe('blocked');
  });

  it('a Skip rule above a Block rule lets the matching client through; the first match decides', () => {
    const { graph, settings } = setup();
    block(settings, {
      id: 'skip',
      description: 'My office',
      action: 'skip',
      sourceCidr: '192.0.2.10/32',
    });
    block(settings);
    const request = (ip: string): TraceRequest => ({
      source: { kind: 'laptop', ip },
      target: 'https://app.example.com/admin',
    });
    const mine = trace(graph, request('192.0.2.10'));
    expect(mine.outcome.kind).toBe('reached');
    expect(mine.hops.some((hop) => hop.title.includes('"My office" skips'))).toBe(true);
    expect(trace(graph, request('198.51.100.7')).outcome.kind).toBe('blocked');
  });

  it('a challenge is also a 403 for a plain client', () => {
    const { graph, settings } = setup();
    block(settings, { action: 'challenge' });
    const result = get(graph, 'https://app.example.com/admin');
    expect(symptomOf(result)).toContain('403');
    expect(result.hops.at(-1)?.title).toContain('challenges');
  });
});

describe('Cloudflare cache', () => {
  it('adds a HIT hop for a matching path and still follows the MISS path to the origin', () => {
    const { graph, settings } = setup();
    settings.cacheRules.push({
      id: 'c1',
      pathPrefix: '/static',
      edgeTtlSec: 3600,
      hitRatioPercent: 90,
    });
    const hit = get(graph, 'https://app.example.com/static/app.js');
    expect(
      hit.hops.some(
        (hop) => hop.title === "Served from Cloudflare's cache (HIT for 90% of requests)",
      ),
    ).toBe(true);
    expect(hit.outcome.kind).toBe('reached');
    const other = get(graph, 'https://app.example.com/api');
    expect(other.hops.some((hop) => hop.title.includes('cache'))).toBe(false);
  });
});
