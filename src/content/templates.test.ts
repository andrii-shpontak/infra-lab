import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../engine/counterRandom';
import { deriveEdges } from '../engine/graph/edges';
import { parseProject } from '../engine/model/schema';
import { resolveNodeVariables } from '../engine/variables/resolve';
import { fqdnOf, hostByPublicIp, resolveDnsName } from '../engine/graph/derived';
import { publishConflicts, validateDnsRecord } from '../engine/graph/validation';
import { runAudit } from '../engine/audit/run';
import { trace } from '../engine/reachability/trace';
import { PROJECT_TEMPLATES } from './templates';

const ENVIRONMENT_RULE_IDS = [
  'cross-environment-connection',
  'cross-environment-route',
  'shared-secret',
  'empty-secret',
  'environments-share-network',
  'route-not-reachable',
];

const POOL_RULE_IDS = [
  'no-health-checks-in-pool',
  'pool-exceeds-db-connections',
  'active-without-healthcheck',
];

const now = new Date('2026-01-01T00:00:00.000Z');

describe('PROJECT_TEMPLATES', () => {
  it('lists the four templates', () => {
    expect(PROJECT_TEMPLATES.map((t) => t.id)).toEqual([
      'blank',
      'node-postgres',
      'fullstack',
      'multi-cloud',
    ]);
  });

  describe.each(PROJECT_TEMPLATES)('$id', (template) => {
    const project = template.build(createCounterRandom(), now);
    it('passes parseProject', () => {
      expect(parseProject(project)).toEqual({ ok: true, project });
    });
    it('has no resolve problems', () => {
      for (const node of project.graph.nodes) {
        for (const resolved of resolveNodeVariables(project.graph, node.id)) {
          expect(resolved.problems).toEqual([]);
        }
      }
    });
    it('has no publish conflicts', () => {
      expect(publishConflicts(project.graph)).toEqual([]);
    });
    it('has only valid DNS records', () => {
      for (const zone of project.graph.dnsZones) {
        for (const record of zone.records) expect(validateDnsRecord(zone, record)).toBeNull();
      }
    });
    it('has exactly one production environment holding every service', () => {
      const [environment] = project.graph.environments;
      expect(project.graph.environments).toEqual([
        { id: environment?.id, name: 'production', tier: 'production' },
      ]);
      expect(project.graph.nodes.every((n) => n.environmentId === environment?.id)).toBe(true);
    });
    it('gets no finding from the environment rules', () => {
      expect(
        runAudit(project.graph, new Set())
          .filter((f) => ENVIRONMENT_RULE_IDS.includes(f.ruleId))
          .map((f) => f.message),
      ).toEqual([]);
    });
    it('gets no finding from the pool and health check rules', () => {
      expect(
        runAudit(project.graph, new Set())
          .filter((f) => POOL_RULE_IDS.includes(f.ruleId))
          .map((f) => f.message),
      ).toEqual([]);
    });
    it('has a layout position for every node', () => {
      for (const node of project.graph.nodes) expect(project.layout[node.id]).toBeDefined();
    });
  });

  it('blank is empty', () => {
    expect(PROJECT_TEMPLATES[0]?.build(createCounterRandom(), now).graph.nodes).toEqual([]);
  });

  it('node-postgres wires api to postgres', () => {
    const project = PROJECT_TEMPLATES[1]?.build(createCounterRandom(), now);
    if (!project) throw new Error('template expected');
    expect(project.graph.nodes.map((n) => n.name)).toEqual(['api', 'postgres']);
    expect(deriveEdges(project.graph).map((e) => `${e.kind}:${e.labels.join()}`)).toEqual([
      'reference:DATABASE_URL',
    ]);
  });

  it('fullstack wires proxy, web, api, postgres and redis', () => {
    const project = PROJECT_TEMPLATES[2]?.build(createCounterRandom(), now);
    if (!project) throw new Error('template expected');
    const nameOf = (id: string): string => project.graph.nodes.find((n) => n.id === id)?.name ?? id;
    const edges = deriveEdges(project.graph).map(
      (e) => `${e.kind} ${nameOf(e.sourceId)}->${nameOf(e.targetId)} [${e.labels.join()}]`,
    );
    expect(edges).toEqual([
      'route caddy->web [*/]',
      'route caddy->api [*/api]',
      'reference api->postgres [DATABASE_URL]',
      'reference api->redis [REDIS_URL]',
    ]);
    const web = project.graph.nodes.find((n) => n.name === 'web');
    expect(web).toMatchObject({
      kind: 'app',
      source: { type: 'image', image: 'nginx:alpine' },
      listen: [{ port: 80 }],
    });
  });

  it('node-postgres stays undeployed', () => {
    const project = PROJECT_TEMPLATES[1]?.build(createCounterRandom(), now);
    expect(project?.graph.hosts).toEqual([]);
    expect(project?.graph.nodes.every((n) => n.placement === null)).toBe(true);
  });

  it('fullstack runs everything on one Hetzner host and only caddy publishes ports', () => {
    const project = PROJECT_TEMPLATES[2]?.build(createCounterRandom(), now);
    if (!project) throw new Error('template expected');
    expect(project.graph.hosts).toHaveLength(1);
    const host = project.graph.hosts[0];
    expect(host).toMatchObject({ name: 'app-1', provider: 'hetzner' });
    for (const node of project.graph.nodes) {
      expect(node.placement?.hostId).toBe(host?.id);
      expect(node.placement?.publish).toEqual(
        node.name === 'caddy'
          ? [
              { hostAddress: '0.0.0.0', hostPort: 80, containerPort: 80, protocol: 'tcp' },
              { hostAddress: '0.0.0.0', hostPort: 443, containerPort: 443, protocol: 'tcp' },
            ]
          : [],
      );
    }
  });

  it('multi-cloud spreads the app over AWS and Hetzner, joined by WireGuard and Cloudflare DNS', () => {
    const project = PROJECT_TEMPLATES[3]?.build(createCounterRandom(), now);
    if (!project) throw new Error('template expected');
    const { graph } = project;
    const app1 = graph.hosts.find((h) => h.name === 'app-1');
    const db1 = graph.hosts.find((h) => h.name === 'db-1');
    expect(app1).toMatchObject({ provider: 'aws', region: 'eu-central-1' });
    expect(db1).toMatchObject({ provider: 'hetzner', region: 'fsn1' });
    const hostOf = (name: string): string | undefined =>
      graph.hosts.find((h) => h.id === graph.nodes.find((n) => n.name === name)?.placement?.hostId)
        ?.name;
    expect([hostOf('caddy'), hostOf('api'), hostOf('postgres')]).toEqual([
      'app-1',
      'app-1',
      'db-1',
    ]);

    expect(graph.networks).toHaveLength(1);
    const wg = graph.networks[0];
    expect(wg).toMatchObject({ name: 'wg', kind: 'wireguard', provider: null });
    expect(app1?.interfaces.map((i) => i.networkId)).toEqual([wg?.id]);
    expect(db1?.interfaces.map((i) => i.networkId)).toEqual([wg?.id]);

    const nameOf = (id: string): string => graph.nodes.find((n) => n.id === id)?.name ?? id;
    expect(deriveEdges(graph).map((e) => `${nameOf(e.sourceId)}->${nameOf(e.targetId)}`)).toEqual([
      'caddy->api',
      'api->postgres',
    ]);

    const zone = graph.dnsZones[0];
    expect(zone).toMatchObject({ domain: 'example.com', provider: 'cloudflare' });
    expect(zone?.records.map((r) => [r.name, r.type, r.value, r.proxied])).toEqual([
      ['@', 'A', app1?.publicIp, true],
      ['api', 'A', app1?.publicIp, true],
    ]);
    for (const record of zone?.records ?? []) {
      expect(hostByPublicIp(graph, record.value)).toBe(app1);
      if (!zone) continue;
      const resolution = resolveDnsName(graph, fqdnOf(zone, record));
      expect(resolution.problem).toBeNull();
      expect(resolution.proxied).toBe(true);
    }
  });

  it('multi-cloud: api reaches postgres by name even though they are on different servers', () => {
    const project = PROJECT_TEMPLATES[3]?.build(createCounterRandom(), now);
    const api = project?.graph.nodes.find((n) => n.name === 'api');
    if (!project || !api) throw new Error('template expected');
    const url = resolveNodeVariables(project.graph, api.id).find((v) => v.key === 'DATABASE_URL');
    expect(url?.value).toContain('@postgres:5432/');
  });

  it('multi-cloud opens 80 and 443 in the app-1 security group so the web path works', () => {
    const project = PROJECT_TEMPLATES[3]?.build(createCounterRandom(), now);
    const app1 = project?.graph.hosts.find((h) => h.name === 'app-1');
    expect(
      app1?.cloudFirewall.inbound.map((r) => [
        r.ports.from,
        r.ports.to,
        r.protocol,
        r.source,
        r.description,
      ]),
    ).toEqual([
      [22, 22, 'tcp', '0.0.0.0/0', 'SSH (launch wizard default)'],
      [80, 80, 'tcp', '0.0.0.0/0', 'HTTP'],
      [443, 443, 'tcp', '0.0.0.0/0', 'HTTPS'],
    ]);
  });

  it('multi-cloud: https://api.example.com reaches api through Cloudflare and caddy', () => {
    const project = PROJECT_TEMPLATES[3]?.build(createCounterRandom(), now);
    if (!project) throw new Error('template expected');
    const api = project.graph.nodes.find((n) => n.name === 'api');
    const result = trace(project.graph, {
      source: { kind: 'internet' },
      target: 'https://api.example.com',
    });
    expect(result.outcome).toEqual({ kind: 'reached', target: { type: 'service', id: api?.id } });
    const layers = result.hops.map((hop) => hop.layer);
    expect(layers).toContain('cdn');
    expect(layers).toContain('proxy');
    expect(result.hops.some((hop) => hop.status === 'fail')).toBe(false);
  });

  it('multi-cloud: the only audit error is api -> postgres', () => {
    const project = PROJECT_TEMPLATES[3]?.build(createCounterRandom(), now);
    if (!project) throw new Error('template expected');
    const errors = runAudit(project.graph, new Set()).filter((f) => f.severity === 'error');
    expect(errors.map((f) => [f.ruleId, f.message])).toEqual([
      [
        'unreachable-dependency',
        "api can't reach postgres: Docker DNS can't see postgres from api.",
      ],
    ]);
  });

  it('fullstack has no audit errors and its public IP reaches the service behind the / route', () => {
    const project = PROJECT_TEMPLATES[2]?.build(createCounterRandom(), now);
    if (!project) throw new Error('template expected');
    expect(runAudit(project.graph, new Set()).filter((f) => f.severity === 'error')).toEqual([]);
    const ip = project.graph.hosts[0]?.publicIp ?? '';
    const web = project.graph.nodes.find((n) => n.name === 'web');
    const result = trace(project.graph, { source: { kind: 'internet' }, target: `http://${ip}` });
    expect(result.outcome).toEqual({ kind: 'reached', target: { type: 'service', id: web?.id } });
  });
});
