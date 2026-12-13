import { describe, expect, it } from 'vitest';
import { defaultCloudflareSettings } from '../model/defaults';
import { createCounterRandom } from '../counterRandom';
import { deriveEdges } from '../graph/edges';
import { buildBaseline } from '../../content/incidents/baselines';
import { PROJECT_TEMPLATES } from '../../content/templates';
import { app, database, deploy, first, graphWithHosts, proxy, pub, variable } from '../testing';
import { connectionRequest, suggestTargets } from './suggest';

const template = (id: string) => {
  const found = PROJECT_TEMPLATES.find((t) => t.id === id);
  if (!found) throw new Error('template expected');
  return found.build(createCounterRandom(), new Date('2026-01-01T00:00:00.000Z')).graph;
};

describe('suggestTargets', () => {
  it('offers DNS names, SSH and published ports for the internet', () => {
    const graph = template('multi-cloud');
    const targets = suggestTargets(graph, { kind: 'internet' }).map((s) => s.target);
    expect(targets).toContain('https://example.com');
    expect(targets).toContain('https://api.example.com');
    expect(targets).toContain('ssh root@203.0.113.2');
    expect(targets).toContain('http://203.0.113.2:443');
    expect(new Set(targets).size).toBe(targets.length);
  });

  it('skips wildcard records, loopback publications and servers without a public IP', () => {
    const { graph, hosts } = graphWithHosts('hetzner', 'home');
    const web = app('web');
    deploy(graph, web, first(hosts), [pub(8080, 3000, '127.0.0.1'), pub(9090, 3000)]);
    graph.dnsZones.push({
      id: 'z',
      domain: 'example.com',
      provider: 'cloudflare',
      cloudflare: defaultCloudflareSettings(),
      records: [{ id: 'r', name: '*', type: 'A', value: '203.0.113.2', ttl: 300, proxied: false }],
    });
    const targets = suggestTargets(graph, { kind: 'laptop', ip: '192.0.2.10' }).map(
      (s) => s.target,
    );
    expect(targets).toEqual(['ssh root@203.0.113.2', 'http://203.0.113.2:9090']);
  });

  it('uses tcp for published databases', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    deploy(graph, database('db'), first(hosts), [pub(5432)]);
    expect(suggestTargets(graph, { kind: 'internet' }).map((s) => s.target)).toContain(
      'tcp://203.0.113.2:5432',
    );
  });

  it("offers a service's own URLs without passwords, then other placed services", () => {
    const graph = template('multi-cloud');
    const api = graph.nodes.find((n) => n.name === 'api');
    if (!api) throw new Error('api expected');
    const suggestions = suggestTargets(graph, { kind: 'service', nodeId: api.id });
    expect(suggestions[0]).toEqual({ label: 'DATABASE_URL', target: 'postgres://postgres/app' });
    expect(suggestions.map((s) => s.target)).toContain('tcp://postgres:5432');
    expect(suggestions.map((s) => s.target)).toContain('http://caddy:80');
    expect(suggestions.map((s) => s.target)).not.toContain('http://api:3000');
    expect(JSON.stringify(suggestions)).not.toContain('@');
  });
});

describe('connectionRequest', () => {
  it('builds the request from the variable that references the target', () => {
    const graph = template('multi-cloud');
    const edge = deriveEdges(graph).find((e) => e.kind === 'reference');
    if (!edge) throw new Error('edge expected');
    expect(connectionRequest(graph, edge)).toEqual({
      source: { kind: 'service', nodeId: edge.sourceId },
      target: 'postgres://postgres/app',
    });
  });

  it('falls back to the first port when no variable looks like a URL', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    const api = app('api', [variable('DB_HOST', '${{db.HOST}}')]);
    const db = database('db');
    deploy(graph, api, first(hosts));
    deploy(graph, db, first(hosts));
    const edge = deriveEdges(graph)[0];
    if (!edge) throw new Error('edge expected');
    expect(connectionRequest(graph, edge)?.target).toBe('tcp://db:5432');
  });

  it('checks a proxy route against its upstream port', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    const api = app('api');
    deploy(graph, api, first(hosts));
    deploy(graph, proxy('gw', [{ target: api, port: 4000 }]), first(hosts));
    const edge = deriveEdges(graph)[0];
    if (!edge) throw new Error('edge expected');
    expect(connectionRequest(graph, edge)).toEqual({
      source: { kind: 'service', nodeId: 'gw' },
      target: 'http://api:4000',
    });
  });

  it('dials the private address when the proxy and the upstream are on different servers', () => {
    const { graph } = buildBaseline('two-servers', 'test', createCounterRandom(), new Date(0));
    const caddy = graph.nodes.find((n) => n.name === 'caddy');
    const api = graph.nodes.find((n) => n.name === 'api');
    const edge = deriveEdges(graph).find(
      (e) => e.kind === 'route' && e.sourceId === caddy?.id && e.targetId === api?.id,
    );
    if (!edge) throw new Error('edge expected');
    expect(connectionRequest(graph, edge)?.target).toMatch(/^http:\/\/10\.\d+\.\d+\.\d+:8080$/);
  });

  it('returns null when the target has no port to try', () => {
    const { graph } = graphWithHosts('hetzner');
    const api = app('api', [variable('X', '${{db.HOST}}')]);
    const db = database('db');
    db.listen = [];
    graph.nodes.push(api, db);
    const edge = deriveEdges(graph)[0];
    if (!edge) throw new Error('edge expected');
    expect(connectionRequest(graph, edge)).toBeNull();
  });
});
