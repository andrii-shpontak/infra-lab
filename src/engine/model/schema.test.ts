import { describe, expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import { createCounterRandom } from '../counterRandom';
import {
  createDnsZone,
  createEmptyProject,
  createHost,
  createLoadBalancer,
  createManagedDatabase,
  createNode,
  createPrivateNetwork,
} from '../graph/factories';
import { defaultCloudflareSettings } from './defaults';
import { connect } from '../graph/operations';
import { attachHost, placeService, removeNetwork } from '../graph/topology';
import v1Fullstack from './__fixtures__/v1-fullstack.json';
import v2MultiCloud from './__fixtures__/v2-multi-cloud.json';
import v3Fullstack from './__fixtures__/v3-fullstack.json';
import v4Clouds from './__fixtures__/v4-clouds.json';
import { migrateProject } from './migrations';
import { labProjectSchema, parseProject } from './schema';
import type { LabProject } from './types';

type Inferred = z.infer<typeof labProjectSchema>;

describe('labProjectSchema types', () => {
  it('is assignable to and from LabProject without casts', () => {
    const toModel = (value: Inferred): LabProject => value;
    const fromModel = (value: LabProject): Inferred => value;
    expectTypeOf(toModel).returns.toEqualTypeOf<LabProject>();
    expectTypeOf(fromModel).returns.toEqualTypeOf<Inferred>();
  });
});

function sampleProject(): LabProject {
  const random = createCounterRandom();
  const project = createEmptyProject('Sample', random, new Date('2026-01-01T00:00:00.000Z'));
  const environmentId = project.graph.environments[0]?.id ?? '';
  const caddy = createNode(
    { kind: 'proxy', engine: 'caddy' },
    project.graph,
    random,
    environmentId,
  );
  project.graph.nodes.push(caddy);
  const api = createNode({ kind: 'app' }, project.graph, random, environmentId);
  project.graph.nodes.push(api);
  const pg = createNode(
    { kind: 'database', engine: 'postgres' },
    project.graph,
    random,
    environmentId,
  );
  project.graph.nodes.push(pg);
  connect(project.graph, caddy.id, api.id, random);
  connect(project.graph, api.id, pg.id, random);
  project.layout[api.id] = { x: 1, y: 2 };
  return project;
}

const errorOf = (input: unknown): string => {
  const result = parseProject(input);
  if (result.ok) throw new Error('expected failure');
  return result.error;
};

describe('parseProject', () => {
  it('accepts a valid project (also after a JSON round trip)', () => {
    const project = sampleProject();
    expect(parseProject(project)).toEqual({ ok: true, project });
    expect(parseProject(JSON.parse(JSON.stringify(project)))).toEqual({ ok: true, project });
  });
  it('rejects non-objects', () => {
    expect(parseProject(null).ok).toBe(false);
    expect(parseProject('x').ok).toBe(false);
  });
  it('reports the field path for schema violations', () => {
    const project = structuredClone(sampleProject());
    const node = project.graph.nodes[1];
    if (node?.kind !== 'app') throw new Error('app expected');
    node.listen[0] = { address: '1.2.3.4' as never, port: 70000, protocol: 'http' };
    const error = errorOf(project);
    expect(error).toContain('graph.nodes.1.listen.0.address');
    expect(error).toContain('graph.nodes.1.listen.0.port');
  });
  it('rejects an unknown schemaVersion', () => {
    expect(errorOf({ ...sampleProject(), schemaVersion: 8 })).toBe('Unsupported schemaVersion 8');
    expect(errorOf({ ...sampleProject(), schemaVersion: 0 })).toBe('Unsupported schemaVersion 0');
  });
  it('rejects a missing schemaVersion', () => {
    const raw: Record<string, unknown> = { ...sampleProject() };
    delete raw['schemaVersion'];
    expect(errorOf(raw)).toContain('schemaVersion');
  });
  it('rejects an unknown node kind', () => {
    const project: unknown = JSON.parse(JSON.stringify(sampleProject()));
    expect(
      errorOf({
        ...(project as object),
        graph: { nodes: [{ kind: 'queue' }], hosts: [], networks: [], dnsZones: [] },
      }),
    ).toContain('graph.nodes.0.kind');
  });
  it('rejects an invalid node name', () => {
    const project = sampleProject();
    const node = project.graph.nodes[0];
    if (!node) throw new Error('node expected');
    node.name = 'Bad_Name';
    expect(errorOf(project)).toContain('graph.nodes.0.name');
  });
  it('rejects duplicate node names', () => {
    const project = sampleProject();
    const [first, second] = project.graph.nodes;
    if (!first || !second) throw new Error('nodes expected');
    second.name = first.name;
    expect(errorOf(project)).toBe(
      `graph.nodes.1.name: duplicate node name "${first.name}" in this environment`,
    );
  });
  it('accepts the same node name in two environments', () => {
    const project = sampleProject();
    const [first, second] = project.graph.nodes;
    if (!first || !second) throw new Error('nodes expected');
    project.graph.environments.push({ id: 'env-staging', name: 'staging', tier: 'staging' });
    second.name = first.name;
    second.environmentId = 'env-staging';
    expect(parseProject(project).ok).toBe(true);
  });
  it('rejects an empty environment list', () => {
    const project = sampleProject();
    project.graph.environments = [];
    expect(errorOf(project)).toContain('graph.environments');
  });
  it('rejects duplicate environment ids and names', () => {
    const project = sampleProject();
    const [production] = project.graph.environments;
    if (!production) throw new Error('environment expected');
    project.graph.environments.push({ ...production, name: 'staging' });
    expect(errorOf(project)).toBe(
      `graph.environments.1.id: duplicate environment id "${production.id}"`,
    );
    project.graph.environments[1] = { id: 'env-2', name: production.name, tier: 'staging' };
    expect(errorOf(project)).toBe(
      `graph.environments.1.name: duplicate environment name "${production.name}"`,
    );
  });
  it('rejects an invalid environment name or tier', () => {
    const project = sampleProject();
    const [production] = project.graph.environments;
    if (!production) throw new Error('environment expected');
    production.name = 'Bad_Name';
    expect(errorOf(project)).toContain('graph.environments.0.name');
    production.name = 'production';
    production.tier = 'qa' as never;
    expect(errorOf(project)).toContain('graph.environments.0.tier');
  });
  it('rejects a node in an unknown environment', () => {
    const project = sampleProject();
    const [node] = project.graph.nodes;
    if (!node) throw new Error('node expected');
    node.environmentId = 'ghost';
    expect(errorOf(project)).toBe('graph.nodes.0.environmentId: no environment with id "ghost"');
  });
  it('rejects duplicate node ids', () => {
    const project = sampleProject();
    const [first, second] = project.graph.nodes;
    if (!first || !second) throw new Error('nodes expected');
    second.id = first.id;
    expect(errorOf(project)).toBe(`graph.nodes.1.id: duplicate node id "${first.id}"`);
  });
  it('rejects a route with a dangling targetId', () => {
    const project = sampleProject();
    const caddy = project.graph.nodes[0];
    if (caddy?.kind !== 'proxy') throw new Error('proxy expected');
    const route = caddy.routes[0];
    if (!route) throw new Error('route expected');
    route.targetId = 'ghost';
    expect(errorOf(project)).toBe('graph.nodes.0.routes.0.targetId: no node with id "ghost"');
  });
});

function topologyProject(): LabProject {
  const project = sampleProject();
  const random = createCounterRandom();
  const { graph } = project;
  const aws = createHost('aws', graph, random);
  graph.hosts.push(aws);
  const hetzner = createHost('hetzner', graph, random);
  graph.hosts.push(hetzner);
  const wg = createPrivateNetwork('wireguard', null, graph, random);
  graph.networks.push(wg);
  attachHost(graph, aws.id, wg.id);
  attachHost(graph, hetzner.id, wg.id);
  const api = graph.nodes[1];
  if (!api) throw new Error('node expected');
  placeService(graph, api.id, aws.id);
  const zone = createDnsZone('cloudflare', graph, random);
  zone.records.push(
    { id: 'r1', name: 'api', type: 'A', value: '203.0.113.2', ttl: 1, proxied: true },
    { id: 'r2', name: 'www', type: 'CNAME', value: 'api.example.com', ttl: 300, proxied: false },
  );
  graph.dnsZones.push(zone);
  return project;
}

/** Applies a mutation to a deep copy of a valid topology project and returns the validation error. */
function topologyError(mutate: (project: LabProject) => void): string {
  const project = structuredClone(topologyProject());
  mutate(project);
  return errorOf(project);
}

function required<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error('fixture value missing');
  return value;
}

describe('topology invariants', () => {
  it('accepts a valid topology (also after a JSON round trip)', () => {
    const project = topologyProject();
    expect(parseProject(project)).toEqual({ ok: true, project });
    expect(parseProject(JSON.parse(JSON.stringify(project)))).toEqual({ ok: true, project });
  });
  it('rejects duplicate host ids', () => {
    expect(
      topologyError((p) => {
        required(p.graph.hosts[1]).id = required(p.graph.hosts[0]).id;
      }),
    ).toContain('graph.hosts.1.id: duplicate host id');
  });
  it('rejects duplicate host names', () => {
    expect(
      topologyError((p) => {
        required(p.graph.hosts[1]).name = required(p.graph.hosts[0]).name;
      }),
    ).toContain('graph.hosts.1.name: duplicate host name');
  });
  it('rejects duplicate network ids and names', () => {
    const second = (p: LabProject): void => {
      p.graph.networks.push({ ...required(p.graph.networks[0]) });
    };
    expect(topologyError(second)).toContain('graph.networks.1.id: duplicate network id');
    expect(
      topologyError((p) => {
        second(p);
        required(p.graph.networks[1]).id = 'other';
      }),
    ).toContain('graph.networks.1.name: duplicate network name');
  });
  it('keeps hosts, networks and services in separate namespaces', () => {
    const project = topologyProject();
    const host = required(project.graph.hosts[0]);
    const network = required(project.graph.networks[0]);
    const node = required(project.graph.nodes[0]);
    host.name = node.name;
    network.name = node.name;
    host.id = node.id;
    network.id = node.id;
    for (const iface of host.interfaces) iface.networkId = network.id;
    for (const iface of required(project.graph.hosts[1]).interfaces) iface.networkId = network.id;
    required(project.graph.nodes[1]).placement = null;
    expect(parseProject(project).ok).toBe(true);
  });
  it('rejects an invalid host name', () => {
    expect(
      topologyError((p) => {
        required(p.graph.hosts[0]).name = 'Bad_Name';
      }),
    ).toContain('graph.hosts.0.name');
  });
  it('rejects an invalid publicIp', () => {
    expect(
      topologyError((p) => {
        required(p.graph.hosts[0]).publicIp = '256.1.1.1';
      }),
    ).toContain('graph.hosts.0.publicIp');
  });
  it('accepts a null publicIp', () => {
    const project = topologyProject();
    required(project.graph.hosts[0]).publicIp = null;
    expect(parseProject(project).ok).toBe(true);
  });
  it('rejects an invalid network cidr', () => {
    expect(
      topologyError((p) => {
        required(p.graph.networks[0]).cidr = '10.100.0.5/24';
      }),
    ).toContain('graph.networks.0.cidr');
  });
  it('rejects an invalid Docker network cidr', () => {
    expect(
      topologyError((p) => {
        required(required(p.graph.hosts[0]).dockerNetworks[0]).cidr = 'nope';
      }),
    ).toContain('graph.hosts.0.dockerNetworks.0.cidr');
  });
  it('rejects an interface in a network that does not exist', () => {
    expect(
      topologyError((p) => {
        required(required(p.graph.hosts[0]).interfaces[0]).networkId = 'ghost';
      }),
    ).toBe('graph.hosts.0.interfaces.0.networkId: no network with id "ghost"');
  });
  it('rejects an interface ip outside the network cidr', () => {
    expect(
      topologyError((p) => {
        required(required(p.graph.hosts[0]).interfaces[0]).ip = '192.168.0.2';
      }),
    ).toContain('graph.hosts.0.interfaces.0.ip');
  });
  it('rejects the same ip twice in one network', () => {
    expect(
      topologyError((p) => {
        required(required(p.graph.hosts[1]).interfaces[0]).ip = required(
          required(p.graph.hosts[0]).interfaces[0],
        ).ip;
      }),
    ).toContain('graph.hosts.1.interfaces.0.ip');
  });
  it('rejects a placement on a missing host', () => {
    expect(
      topologyError((p) => {
        required(required(p.graph.nodes[1]).placement).hostId = 'ghost';
      }),
    ).toBe('graph.nodes.1.placement.hostId: no host with id "ghost"');
  });
  it('rejects a placement on a Docker network of another host', () => {
    expect(
      topologyError((p) => {
        const other = required(required(p.graph.hosts[1]).dockerNetworks[0]);
        required(required(p.graph.nodes[1]).placement).dockerNetworkIds = [other.id];
      }),
    ).toContain('graph.nodes.1.placement.dockerNetworkIds.0');
  });
  it.each([0, 65536, 1.5])('rejects publish host port %s', (port) => {
    expect(
      topologyError((p) => {
        required(p.graph.nodes[1]).placement?.publish.push({
          hostAddress: '0.0.0.0',
          hostPort: port,
          containerPort: 80,
          protocol: 'tcp',
        });
      }),
    ).toContain('graph.nodes.1.placement.publish.0.hostPort');
  });
  it('rejects an out-of-range publish container port', () => {
    expect(
      topologyError((p) => {
        required(p.graph.nodes[1]).placement?.publish.push({
          hostAddress: '0.0.0.0',
          hostPort: 80,
          containerPort: 70000,
          protocol: 'tcp',
        });
      }),
    ).toContain('graph.nodes.1.placement.publish.0.containerPort');
  });
  it('accepts any IPv4 as a publish host address, even one the server does not own', () => {
    const project = structuredClone(topologyProject());
    required(project.graph.nodes[1]).placement?.publish.push({
      hostAddress: '10.100.0.3',
      hostPort: 80,
      containerPort: 80,
      protocol: 'tcp',
    });
    expect(parseProject(project)).toEqual({ ok: true, project });
  });
  it('rejects a publish host address that is not IPv4', () => {
    expect(
      topologyError((p) => {
        required(p.graph.nodes[1]).placement?.publish.push({
          hostAddress: 'localhost',
          hostPort: 80,
          containerPort: 80,
          protocol: 'tcp',
        });
      }),
    ).toContain('graph.nodes.1.placement.publish.0.hostAddress');
  });
  it('rejects a firewall rule port out of range', () => {
    expect(
      topologyError((p) => {
        required(required(p.graph.hosts[0]).cloudFirewall.inbound[0]).ports.to = 70000;
      }),
    ).toContain('graph.hosts.0.cloudFirewall.inbound.0.ports.to');
  });
  it('rejects a firewall rule whose range start is above its end', () => {
    expect(
      topologyError((p) => {
        required(required(p.graph.hosts[0]).cloudFirewall.inbound[0]).ports = { from: 90, to: 80 };
      }),
    ).toContain('graph.hosts.0.cloudFirewall.inbound.0.ports');
  });
  it('rejects a host firewall rule with a bad range too', () => {
    expect(
      topologyError((p) => {
        required(p.graph.hosts[1]).hostFirewall.inbound.push({
          id: 'x',
          ports: { from: 90, to: 80 },
          protocol: 'tcp',
          source: '0.0.0.0/0',
          description: '',
        });
      }),
    ).toContain('graph.hosts.1.hostFirewall.inbound.0.ports');
  });
  it('rejects a firewall source that is not a CIDR', () => {
    expect(
      topologyError((p) => {
        required(required(p.graph.hosts[0]).cloudFirewall.inbound[0]).source = '10.0.0.1';
      }),
    ).toContain('graph.hosts.0.cloudFirewall.inbound.0.source');
  });
  it('rejects an A record that is not an IPv4 address', () => {
    expect(
      topologyError((p) => {
        required(required(p.graph.dnsZones[0]).records[0]).value = 'example.com';
      }),
    ).toBe('graph.dnsZones.0.records.0.value: "example.com" is not an IPv4 address');
  });
  it('rejects a CNAME that is not a host name', () => {
    expect(
      topologyError((p) => {
        required(required(p.graph.dnsZones[0]).records[1]).value = '1.2.3.4 ';
      }),
    ).toContain('graph.dnsZones.0.records.1.value');
  });
  it.each(['localhost', 'bad domain', ''])('rejects the zone domain %j', (domain) => {
    expect(
      topologyError((p) => {
        required(p.graph.dnsZones[0]).domain = domain;
      }),
    ).toContain('graph.dnsZones.0.domain');
  });
  it('rejects an unknown host provider and DNS provider', () => {
    expect(
      topologyError((p) => {
        required(p.graph.hosts[0]).provider = 'gcp' as never;
      }),
    ).toContain('graph.hosts.0.provider');
    expect(
      topologyError((p) => {
        required(p.graph.dnsZones[0]).provider = 'godaddy' as never;
      }),
    ).toContain('graph.dnsZones.0.provider');
  });
});

describe('schema v1 migration', () => {
  const sample = (): unknown => structuredClone(v1Fullstack);

  it('migrates a real M1 file without losing anything', () => {
    const result = parseProject(sample());
    if (!result.ok) throw new Error(result.error);
    const { project } = result;
    expect(project.schemaVersion).toBe(7);
    expect(project.graph).toMatchObject({ hosts: [], networks: [], dnsZones: [] });
    expect(project.graph.environments).toEqual([
      { id: 'env-production', name: 'production', tier: 'production' },
    ]);
    expect(project.graph.nodes.every((node) => node.environmentId === 'env-production')).toBe(true);
    expect(project.graph.nodes.every((node) => node.placement === null)).toBe(true);

    expect(project.graph.nodes.map((node) => node.name)).toEqual(
      v1Fullstack.graph.nodes.map((node) => node.name),
    );
    expect(project.graph.nodes.map((node) => node.variables)).toEqual(
      v1Fullstack.graph.nodes.map((node) => node.variables),
    );
    expect(project.layout).toEqual(v1Fullstack.layout);
    expect({ id: project.id, name: project.name, createdAt: project.createdAt }).toEqual({
      id: v1Fullstack.id,
      name: v1Fullstack.name,
      createdAt: v1Fullstack.createdAt,
    });
  });
  it('does not mutate its input', () => {
    const input = sample();
    const before = JSON.stringify(input);
    parseProject(input);
    expect(JSON.stringify(input)).toBe(before);
  });
  it('still validates the migrated project', () => {
    const input = structuredClone(v1Fullstack);
    input.graph.nodes[0] = { ...required(input.graph.nodes[0]), name: 'Bad_Name' };
    expect(errorOf(input)).toContain('graph.nodes.0.name');
  });
  it('leaves current-version input alone and passes non-objects through for the schema to reject', () => {
    const project = sampleProject();
    expect(migrateProject(project)).toEqual({ ok: true, value: project });
    expect(migrateProject(null)).toEqual({ ok: true, value: null });
    expect(migrateProject({ schemaVersion: 8 })).toEqual({
      ok: false,
      error: 'Unsupported schemaVersion 8',
    });
  });
  it('tolerates a malformed v1 graph and lets the schema report it', () => {
    expect(errorOf({ ...(sample() as object), graph: 'nope' })).toContain('graph');
    expect(errorOf({ ...(sample() as object), graph: { nodes: 'nope' } })).toContain('graph.nodes');
  });
});

describe('schema v2 migration', () => {
  it('migrates a real pre-environments export into one production environment', () => {
    const result = parseProject(structuredClone(v2MultiCloud));
    if (!result.ok) throw new Error(result.error);
    const { project } = result;
    expect(project.schemaVersion).toBe(7);
    expect(project.graph.environments).toEqual([
      { id: 'env-production', name: 'production', tier: 'production' },
    ]);
    expect(project.graph.nodes.map((node) => node.environmentId)).toEqual([
      'env-production',
      'env-production',
      'env-production',
    ]);
    expect(project.graph.nodes.map((node) => node.name)).toEqual(
      v2MultiCloud.graph.nodes.map((node) => node.name),
    );
    expect(project.graph.hosts.map((host) => host.name)).toEqual(
      v2MultiCloud.graph.hosts.map((host) => host.name),
    );
    expect(project.graph.dnsZones.map((zone) => zone.domain)).toEqual(
      v2MultiCloud.graph.dnsZones.map((zone) => zone.domain),
    );
    expect(project.layout).toEqual(v2MultiCloud.layout);
  });
  it('does not mutate its input', () => {
    const input = structuredClone(v2MultiCloud);
    const before = JSON.stringify(input);
    parseProject(input);
    expect(JSON.stringify(input)).toBe(before);
  });
  it('chains from v1 through v2, v3, v4, v5 and v6 to v7', () => {
    const migrated = migrateProject(structuredClone(v1Fullstack));
    expect(migrated.ok && migrated.value).toMatchObject({ schemaVersion: 7 });
  });
});

describe('schema v3 migration', () => {
  it('adds the runtime defaults to a real pre-M7 export and keeps the rest', () => {
    const result = parseProject(structuredClone(v3Fullstack));
    if (!result.ok) throw new Error(result.error);
    const { project } = result;
    expect(project.schemaVersion).toBe(7);
    expect(project.graph.nodes.map((node) => node.name)).toEqual(
      v3Fullstack.graph.nodes.map((node) => node.name),
    );
    expect(project.graph.hosts.map((host) => host.publicIp)).toEqual(
      v3Fullstack.graph.hosts.map((host) => host.publicIp),
    );
    expect(project.layout).toEqual(v3Fullstack.layout);
    for (const node of project.graph.nodes) {
      if (node.kind === 'app') {
        expect(node.performance).toEqual({
          cpuMsPerRequest: 20,
          dbQueriesPerRequest: 2,
          dbPoolSize: 10,
          peakMemoryMb: Math.min(256, Math.round(node.resources.memoryMb / 2)),
          logMbPerDay: 20,
        });
        expect(node.autoscaling).toBeNull();
        expect(node.release).toEqual({ strategy: 'recreate', migration: 'none' });
      } else if (node.kind === 'proxy') {
        expect(node.loadBalancing).toEqual({ policy: 'round-robin', healthChecks: 'none' });
      }
    }
  });
  it('gives each database engine its own defaults', () => {
    const result = parseProject(structuredClone(v3Fullstack));
    if (!result.ok) throw new Error(result.error);
    const performance = Object.fromEntries(
      result.project.graph.nodes.flatMap((node) =>
        node.kind === 'database' ? [[node.engine, node.performance]] : [],
      ),
    );
    expect(performance).toEqual({
      postgres: { queryMs: 5, maxConnections: 100 },
      redis: { queryMs: 0.3, maxConnections: 10000 },
    });
  });
  it('does not mutate its input', () => {
    const input = structuredClone(v3Fullstack);
    const before = JSON.stringify(input);
    parseProject(input);
    expect(JSON.stringify(input)).toBe(before);
  });
});

describe('v4 runtime fields', () => {
  function withApp(change: (app: Record<string, unknown>) => void): unknown {
    const input: unknown = structuredClone(sampleProject());
    if (typeof input !== 'object' || input === null) throw new Error('bad sample');
    const json = JSON.parse(JSON.stringify(input)) as {
      graph: { nodes: Record<string, unknown>[] };
    };
    const app = json.graph.nodes.find((node) => node['kind'] === 'app');
    if (!app) throw new Error('sample has no app');
    change(app);
    return json;
  }

  it('accepts autoscaling within bounds', () => {
    const input = withApp((app) => {
      app['autoscaling'] = { min: 1, max: 4, targetCpuPercent: 70 };
    });
    expect(parseProject(input).ok).toBe(true);
  });
  it.each([
    ['min above max', { min: 3, max: 2, targetCpuPercent: 70 }],
    ['target below 10', { min: 1, max: 2, targetCpuPercent: 5 }],
    ['target above 95', { min: 1, max: 2, targetCpuPercent: 99 }],
    ['zero min', { min: 0, max: 2, targetCpuPercent: 70 }],
  ])('rejects autoscaling with %s', (_label, autoscaling) => {
    const input = withApp((app) => {
      app['autoscaling'] = autoscaling;
    });
    expect(parseProject(input).ok).toBe(false);
  });
  it('rejects non-positive performance numbers and unknown strategies', () => {
    expect(
      parseProject(
        withApp((app) => {
          app['performance'] = { cpuMsPerRequest: 0, dbQueriesPerRequest: 2, dbPoolSize: 10 };
        }),
      ).ok,
    ).toBe(false);
    expect(
      parseProject(
        withApp((app) => {
          app['release'] = { strategy: 'yolo', migration: 'none' };
        }),
      ).ok,
    ).toBe(false);
  });
});

describe('schema v5 migration (from v4)', () => {
  const migrated = (): LabProject => {
    const result = parseProject(structuredClone(v4Clouds));
    if (!result.ok) throw new Error(result.error);
    return result.project;
  };

  it('keeps everything of a real v4 export and adds the cloud defaults', () => {
    const { graph, schemaVersion, layout } = migrated();
    expect(schemaVersion).toBe(7);
    expect(layout).toEqual(v4Clouds.layout);
    expect(graph.nodes.map((node) => node.name)).toEqual(
      v4Clouds.graph.nodes.map((node) => node.name),
    );
    expect(graph.hosts.map((host) => [host.name, host.publicIp])).toEqual(
      v4Clouds.graph.hosts.map((host) => [host.name, host.publicIp]),
    );
    for (const host of graph.hosts) {
      expect(host).toMatchObject({
        kind: 'server',
        endpoint: null,
        publiclyAccessible: false,
        listeners: [],
      });
      for (const iface of host.interfaces) expect(iface.subnetId).toBeNull();
    }
  });

  it('gives each proxy engine its own origin TLS default', () => {
    const tls = Object.fromEntries(
      migrated().graph.nodes.flatMap((node) =>
        node.kind === 'proxy' ? [[node.name, node.tls]] : [],
      ),
    );
    expect(tls).toEqual({ caddy: 'auto', nginx: 'off' });
  });

  it('gives networks no subnets and only Cloudflare zones their settings', () => {
    const { graph } = migrated();
    expect(graph.networks).toEqual([
      expect.objectContaining({ subnets: [], internetGateway: false, natGatewaySubnetIds: [] }),
    ]);
    const settings = Object.fromEntries(
      graph.dnsZones.map((zone) => [zone.provider, zone.cloudflare]),
    );
    expect(settings).toEqual({
      cloudflare: { sslMode: 'full', alwaysUseHttps: false, wafRules: [], cacheRules: [] },
      route53: null,
    });
  });

  it('does not mutate its input', () => {
    const input = structuredClone(v4Clouds);
    const before = JSON.stringify(input);
    parseProject(input);
    expect(JSON.stringify(input)).toBe(before);
  });
});

describe('v5 cloud invariants', () => {
  function awsProject(): { project: LabProject; random: ReturnType<typeof createCounterRandom> } {
    const random = createCounterRandom();
    const project = createEmptyProject('Cloud', random, new Date('2026-01-01T00:00:00.000Z'));
    project.graph.networks.push(createPrivateNetwork('vpc', 'aws', project.graph, random));
    return { project, random };
  }
  const accepted = (project: LabProject): boolean => parseProject(structuredClone(project)).ok;
  const rejection = (project: LabProject): string => {
    const result = parseProject(structuredClone(project));
    if (result.ok) throw new Error('expected failure');
    return result.error;
  };

  it('creates an AWS VPC with two public and two private subnets and an internet gateway', () => {
    const { project } = awsProject();
    const [vpc] = project.graph.networks;
    expect(
      vpc?.subnets.map((subnet) => [
        subnet.name,
        subnet.cidr,
        subnet.availabilityZone,
        subnet.route,
      ]),
    ).toEqual([
      ['public-a', '10.0.1.0/24', 'eu-central-1a', 'internet-gateway'],
      ['public-b', '10.0.2.0/24', 'eu-central-1b', 'internet-gateway'],
      ['private-a', '10.0.11.0/24', 'eu-central-1a', 'none'],
      ['private-b', '10.0.12.0/24', 'eu-central-1b', 'none'],
    ]);
    expect(vpc).toMatchObject({ internetGateway: true, natGatewaySubnetIds: [] });
    expect(accepted(project)).toBe(true);
  });

  it('requires a subnet for an interface in a VPC that has subnets, with an address inside it', () => {
    const { project, random } = awsProject();
    const host = createHost('aws', project.graph, random);
    project.graph.hosts.push(host);
    const [vpc] = project.graph.networks;
    if (vpc === undefined) throw new Error('vpc expected');
    host.interfaces.push({ networkId: vpc.id, ip: '10.0.1.5', subnetId: null });
    expect(rejection(project)).toContain('must name one of its subnets');
    host.interfaces[0] = { networkId: vpc.id, ip: '10.0.1.5', subnetId: vpc.subnets[2]?.id ?? '' };
    expect(rejection(project)).toContain('is not inside subnet "private-a"');
    host.interfaces[0] = { networkId: vpc.id, ip: '10.0.1.5', subnetId: vpc.subnets[0]?.id ?? '' };
    expect(accepted(project)).toBe(true);
  });

  it('rejects subnets outside the VPC range, overlapping ones, and a NAT gateway in a private subnet', () => {
    const { project } = awsProject();
    const [vpc] = project.graph.networks;
    if (vpc === undefined) throw new Error('vpc expected');
    const subnets = structuredClone(vpc.subnets);
    vpc.subnets.push({
      id: 'x',
      name: 'far',
      cidr: '192.168.0.0/24',
      availabilityZone: 'eu-central-1a',
      route: 'none',
    });
    expect(rejection(project)).toContain('is not inside the VPC range 10.0.0.0/16');
    vpc.subnets = [
      ...subnets,
      {
        id: 'x',
        name: 'dup',
        cidr: '10.0.1.0/25',
        availabilityZone: 'eu-central-1a',
        route: 'none',
      },
    ];
    expect(rejection(project)).toContain('overlaps subnet "public-a"');
    vpc.subnets = subnets;
    vpc.natGatewaySubnetIds = [subnets[2]?.id ?? ''];
    expect(rejection(project)).toContain('a NAT gateway must sit in a public subnet');
    vpc.natGatewaySubnetIds = [subnets[0]?.id ?? ''];
    expect(accepted(project)).toBe(true);
  });

  it('keeps a VPC saved without subnets loadable', () => {
    const { project, random } = awsProject();
    const [vpc] = project.graph.networks;
    if (vpc === undefined) throw new Error('vpc expected');
    vpc.subnets = [];
    const host = createHost('aws', project.graph, random);
    host.interfaces.push({ networkId: vpc.id, ip: '10.0.0.5', subnetId: null });
    project.graph.hosts.push(host);
    expect(accepted(project)).toBe(true);
  });

  it('allows managed databases and load balancers only on AWS, spread over two zones', () => {
    const { project, random } = awsProject();
    const alb = createLoadBalancer(project.graph, random);
    project.graph.hosts.push(alb);
    expect(accepted(project)).toBe(true);
    alb.interfaces = alb.interfaces.slice(0, 1);
    expect(rejection(project)).toContain('at least two Availability Zones');
    const rds = createManagedDatabase(project.graph, random);
    rds.interfaces = rds.interfaces.slice(0, 1);
    project.graph.hosts = [rds];
    expect(rejection(project)).toContain('at least two Availability Zones');
    const elsewhere = createLoadBalancer(project.graph, random);
    elsewhere.provider = 'hetzner';
    project.graph.hosts = [elsewhere];
    expect(rejection(project)).toContain('exists only on AWS');
  });

  it('holds exactly one database on RDS and nothing on an ALB', () => {
    const { project, random } = awsProject();
    const environmentId = project.graph.environments[0]?.id ?? '';
    const rds = createManagedDatabase(project.graph, random);
    const alb = createLoadBalancer(project.graph, random);
    project.graph.hosts.push(rds, alb);
    const postgres = createNode(
      { kind: 'database', engine: 'postgres' },
      project.graph,
      random,
      environmentId,
    );
    const redis = createNode(
      { kind: 'database', engine: 'redis' },
      project.graph,
      random,
      environmentId,
    );
    const app = createNode({ kind: 'app' }, project.graph, random, environmentId);
    project.graph.nodes.push(postgres, redis, app);
    expect(placeService(project.graph, postgres.id, rds.id).ok).toBe(true);
    expect(accepted(project)).toBe(true);
    expect(placeService(project.graph, redis.id, rds.id)).toMatchObject({ ok: false });
    expect(placeService(project.graph, app.id, rds.id)).toMatchObject({ ok: false });
    expect(placeService(project.graph, app.id, alb.id)).toMatchObject({ ok: false });
    redis.placement = { hostId: rds.id, dockerNetworkIds: [], publish: [], kubernetes: null };
    expect(rejection(project)).toContain('holds exactly one database');
    redis.placement = null;
    if (postgres.placement !== null) {
      postgres.placement.publish = [
        { hostAddress: '0.0.0.0', hostPort: 5432, containerPort: 5432, protocol: 'tcp' },
      ];
    }
    expect(rejection(project)).toContain('no Docker and no published ports');
  });

  it('accepts security group sources only in an AWS security group, and rejects other sources', () => {
    const { project, random } = awsProject();
    const aws = createHost('aws', project.graph, random);
    const hetzner = createHost('hetzner', project.graph, random);
    project.graph.hosts.push(aws, hetzner);
    const rule = {
      id: 'r',
      ports: { from: 80, to: 80 },
      protocol: 'tcp' as const,
      source: 'sg:alb',
      description: '',
    };
    aws.cloudFirewall.inbound.push(rule);
    expect(accepted(project)).toBe(true);
    hetzner.cloudFirewall.inbound.push({ ...rule, id: 'r2' });
    expect(rejection(project)).toContain('exists only on AWS');
    hetzner.cloudFirewall.inbound = [];
    aws.hostFirewall.inbound.push({ ...rule, id: 'r3' });
    expect(rejection(project)).toContain('works only in the AWS security group');
    aws.hostFirewall.inbound = [{ ...rule, id: 'r4', source: 'sg:Bad Name' }];
    expect(rejection(project)).toContain('sg:<server name>');
  });

  it('gives exactly the Cloudflare zones their settings', () => {
    const { project, random } = awsProject();
    const zone = createDnsZone('cloudflare', project.graph, random);
    project.graph.dnsZones.push(zone);
    expect(accepted(project)).toBe(true);
    zone.cloudflare = null;
    expect(rejection(project)).toContain('needs its Cloudflare settings');
    zone.provider = 'route53';
    expect(accepted(project)).toBe(true);
    zone.cloudflare = defaultCloudflareSettings();
    expect(rejection(project)).toContain('only a Cloudflare zone has Cloudflare settings');
  });

  it('removing a VPC removes the load balancers and databases inside it', () => {
    const { project, random } = awsProject();
    project.graph.hosts.push(
      createLoadBalancer(project.graph, random),
      createManagedDatabase(project.graph, random),
    );
    const [vpc] = project.graph.networks;
    removeNetwork(project.graph, vpc?.id ?? '');
    expect(project.graph.hosts).toEqual([]);
  });
});
