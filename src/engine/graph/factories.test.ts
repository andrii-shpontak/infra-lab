import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../counterRandom';
import { parseProject } from '../model/schema';
import { resolveNodeVariables } from '../variables/resolve';
import type { Host } from '../model/types';
import { PRODUCTION_ID, first, graphOf, graphWithHosts } from '../testing';
import {
  CONNECTION_VARIABLE,
  createDnsZone,
  createDockerNetwork,
  createEmptyProject,
  createHost,
  createNode,
  createPrivateNetwork,
} from './factories';

describe('createNode', () => {
  it('creates an app with defaults', () => {
    const node = createNode({ kind: 'app' }, graphOf(), createCounterRandom(), PRODUCTION_ID);
    expect(node).toMatchObject({
      kind: 'app',
      name: 'app',
      source: { type: 'image', image: 'node:22-alpine' },
      startCommand: null,
      replicas: 1,
      healthcheck: null,
      resources: { cpu: 0.5, memoryMb: 512 },
      variables: [{ key: 'NODE_ENV', value: 'production', secret: false }],
      listen: [{ address: '0.0.0.0', port: 3000, protocol: 'http' }],
    });
  });

  it.each([
    [
      'postgres',
      '17',
      5432,
      10,
      ['POSTGRES_USER', 'POSTGRES_PASSWORD', 'POSTGRES_DB', 'DATABASE_URL'],
    ],
    [
      'mysql',
      '8.4',
      3306,
      10,
      ['MYSQL_USER', 'MYSQL_PASSWORD', 'MYSQL_ROOT_PASSWORD', 'MYSQL_DATABASE', 'DATABASE_URL'],
    ],
    ['redis', '8', 6379, 1, ['REDIS_PASSWORD', 'REDIS_URL']],
    [
      'mongo',
      '8',
      27017,
      10,
      ['MONGO_INITDB_ROOT_USERNAME', 'MONGO_INITDB_ROOT_PASSWORD', 'MONGO_URL'],
    ],
  ] as const)('creates %s with defaults', (engine, version, port, sizeGb, keys) => {
    const node = createNode(
      { kind: 'database', engine },
      graphOf(),
      createCounterRandom(),
      PRODUCTION_ID,
    );
    expect(node).toMatchObject({
      kind: 'database',
      name: engine,
      engine,
      version,
      volume: { sizeGb },
      listen: [{ address: '0.0.0.0', port, protocol: 'tcp' }],
    });
    expect(node.variables.map((v) => v.key)).toEqual(keys);
    expect(node.variables.some((v) => v.key === CONNECTION_VARIABLE[engine])).toBe(true);
  });

  it('marks passwords secret with 24-character values and the URL stays unmarked until resolved', () => {
    const graph = graphOf();
    const node = createNode(
      { kind: 'database', engine: 'postgres' },
      graph,
      createCounterRandom(),
      PRODUCTION_ID,
    );
    graph.nodes.push(node);
    const password = node.variables.find((v) => v.key === 'POSTGRES_PASSWORD');
    expect(password?.secret).toBe(true);
    expect(password?.value).toHaveLength(24);
    const resolved = resolveNodeVariables(graph, node.id);
    const url = resolved.find((v) => v.key === 'DATABASE_URL');
    expect(url?.secret).toBe(true);
    expect(url?.value).toBe(`postgresql://app:${password?.value ?? ''}@postgres:5432/app`);
    expect(resolved.every((v) => v.problems.length === 0)).toBe(true);
  });

  it.each(['caddy', 'nginx', 'traefik'] as const)('creates %s proxy', (engine) => {
    const node = createNode(
      { kind: 'proxy', engine },
      graphOf(),
      createCounterRandom(),
      PRODUCTION_ID,
    );
    expect(node).toMatchObject({ kind: 'proxy', name: engine, engine, routes: [], variables: [] });
    expect(node.listen.map((l) => l.port)).toEqual([80, 443]);
  });

  it('picks unique names and ids', () => {
    const random = createCounterRandom();
    const graph = graphOf();
    const first = createNode({ kind: 'app' }, graph, random, PRODUCTION_ID);
    graph.nodes.push(first);
    const second = createNode({ kind: 'app' }, graph, random, PRODUCTION_ID);
    expect(first.name).toBe('app');
    expect(second.name).toBe('app-2');
    expect(second.id).not.toBe(first.id);
  });
});

describe('createNode placement', () => {
  it.each([
    { kind: 'app' },
    { kind: 'database', engine: 'redis' },
    { kind: 'proxy', engine: 'nginx' },
  ] as const)('starts %o not deployed', (spec) => {
    expect(createNode(spec, graphOf(), createCounterRandom(), PRODUCTION_ID).placement).toBeNull();
  });
});

describe('createHost', () => {
  it('creates an AWS instance with the launch-wizard Security Group', () => {
    const host = createHost('aws', graphOf(), createCounterRandom());
    expect(host).toMatchObject({
      name: 'ec2',
      provider: 'aws',
      region: 'eu-central-1',
      size: { cpu: 2, memoryMb: 4096 },
      publicIp: '203.0.113.2',
      interfaces: [],
      cloudFirewall: {
        enabled: true,
        inbound: [
          {
            ports: { from: 22, to: 22 },
            protocol: 'tcp',
            source: '0.0.0.0/0',
            description: 'SSH (launch wizard default)',
          },
        ],
      },
      hostFirewall: { enabled: false, inbound: [] },
      dockerNetworks: [{ name: 'default', cidr: '172.18.0.0/16' }],
    });
  });
  it.each([
    ['hetzner', 'hetzner', 'fsn1'],
    ['digitalocean', 'droplet', 'fra1'],
  ] as const)('creates %s with the cloud firewall off', (provider, name, region) => {
    const host = createHost(provider, graphOf(), createCounterRandom());
    expect(host).toMatchObject({
      name,
      region,
      publicIp: '203.0.113.2',
      cloudFirewall: { enabled: false, inbound: [] },
      hostFirewall: { enabled: false, inbound: [] },
      dockerNetworks: [{ name: 'default', cidr: '172.18.0.0/16' }],
    });
  });
  it('creates a home server with no public IP and no cloud firewall', () => {
    const host = createHost('home', graphOf(), createCounterRandom());
    expect(host).toMatchObject({
      name: 'homelab',
      region: 'home',
      publicIp: null,
      cloudFirewall: { enabled: false, inbound: [] },
    });
  });
  it('gives every host a unique id, name and public IP', () => {
    const { hosts } = graphWithHosts('aws', 'aws', 'hetzner', 'hetzner', 'home', 'home');
    expect(new Set(hosts.map((h) => h.id)).size).toBe(6);
    expect(hosts.map((h) => h.name)).toEqual([
      'ec2',
      'ec2-2',
      'hetzner',
      'hetzner-2',
      'homelab',
      'homelab-2',
    ]);
    expect(hosts.map((h) => h.publicIp)).toEqual([
      '203.0.113.2',
      '203.0.113.3',
      '203.0.113.4',
      '203.0.113.5',
      null,
      null,
    ]);
    const ids = hosts.flatMap((h) => [h.id, ...h.dockerNetworks.map((n) => n.id)]);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it('moves on to 198.51.100.0/24 when the first range is full', () => {
    const graph = graphOf();
    for (let n = 2; n < 255; n += 1) {
      const filler = createHost('hetzner', graphOf(), createCounterRandom());
      filler.publicIp = `203.0.113.${String(n)}`;
      graph.hosts.push(filler);
    }
    expect(createHost('aws', graph, createCounterRandom()).publicIp).toBe('198.51.100.2');
  });
  it('reuses an address freed by a deleted host', () => {
    const { graph, hosts } = graphWithHosts('aws', 'aws');
    graph.hosts = graph.hosts.filter((h) => h.id !== first(hosts).id);
    expect(createHost('aws', graph, createCounterRandom()).publicIp).toBe('203.0.113.2');
  });
});

describe('createPrivateNetwork', () => {
  it('creates a VPC on the first free 10.N.0.0/16', () => {
    const graph = graphOf();
    const random = createCounterRandom();
    const first = createPrivateNetwork('vpc', 'aws', graph, random);
    expect(first).toMatchObject({ name: 'vpc', kind: 'vpc', provider: 'aws', cidr: '10.0.0.0/16' });
    graph.networks.push(first);
    const second = createPrivateNetwork('vpc', 'hetzner', graph, random);
    expect(second).toMatchObject({ name: 'vpc-2', provider: 'hetzner', cidr: '10.1.0.0/16' });
    expect(second.id).not.toBe(first.id);
  });
  it('skips a range that overlaps an existing network', () => {
    const graph = graphOf();
    const random = createCounterRandom();
    graph.networks.push({
      id: 'x',
      name: 'other',
      kind: 'wireguard',
      provider: null,
      cidr: '10.0.5.0/24',
      subnets: [],
      internetGateway: false,
      natGatewaySubnetIds: [],
    });
    expect(createPrivateNetwork('vpc', 'aws', graph, random).cidr).toBe('10.1.0.0/16');
  });
  it('creates WireGuard networks on 10.100+N.0.0/24 with no provider', () => {
    const graph = graphOf();
    const random = createCounterRandom();
    const wg = createPrivateNetwork('wireguard', 'aws', graph, random);
    expect(wg).toMatchObject({
      name: 'wg',
      kind: 'wireguard',
      provider: null,
      cidr: '10.100.0.0/24',
    });
    graph.networks.push(wg);
    expect(createPrivateNetwork('wireguard', null, graph, random)).toMatchObject({
      name: 'wg-2',
      cidr: '10.101.0.0/24',
    });
  });
  it('requires a provider that has a private network for a VPC', () => {
    const random = createCounterRandom();
    expect(() => createPrivateNetwork('vpc', null, graphOf(), random)).toThrow(/provider/);
    expect(() => createPrivateNetwork('vpc', 'home', graphOf(), random)).toThrow(/provider/);
  });
});

describe('createDnsZone', () => {
  it('walks through example.com, .net, .org and then example-2.com', () => {
    const graph = graphOf();
    const random = createCounterRandom();
    const domains: string[] = [];
    for (let n = 0; n < 5; n += 1) {
      const zone = createDnsZone('cloudflare', graph, random);
      graph.dnsZones.push(zone);
      domains.push(zone.domain);
    }
    expect(domains).toEqual([
      'example.com',
      'example.net',
      'example.org',
      'example-2.com',
      'example-2.net',
    ]);
    expect(first(graph.dnsZones)).toMatchObject({ provider: 'cloudflare', records: [] });
    expect(new Set(graph.dnsZones.map((z) => z.id)).size).toBe(5);
  });
});

describe('createDockerNetwork', () => {
  it('names the network net, net-2... and takes the next free 172.x range', () => {
    const { hosts, random } = graphWithHosts('aws');
    const host: Host = first(hosts);
    const one = createDockerNetwork(host, random);
    host.dockerNetworks.push(one);
    const two = createDockerNetwork(host, random);
    expect(one).toMatchObject({ name: 'net', cidr: '172.19.0.0/16' });
    expect(two).toMatchObject({ name: 'net-2', cidr: '172.20.0.0/16' });
    expect(two.id).not.toBe(one.id);
  });
  it('reuses a range freed on the same host and ignores other hosts', () => {
    const { hosts, random } = graphWithHosts('aws', 'aws');
    const [a, b] = hosts;
    if (!a || !b) throw new Error('hosts expected');
    a.dockerNetworks.push(createDockerNetwork(a, random));
    expect(createDockerNetwork(b, random).cidr).toBe('172.19.0.0/16');
    a.dockerNetworks.splice(1, 1);
    expect(createDockerNetwork(a, random).cidr).toBe('172.19.0.0/16');
  });
});

describe('createEmptyProject', () => {
  it('creates a project that passes parseProject', () => {
    const project = createEmptyProject(
      'Demo',
      createCounterRandom(),
      new Date('2026-01-02T03:04:05.000Z'),
    );
    expect(project).toMatchObject({
      schemaVersion: 6,
      name: 'Demo',
      createdAt: '2026-01-02T03:04:05.000Z',
      updatedAt: '2026-01-02T03:04:05.000Z',
      graph: {
        environments: [{ name: 'production', tier: 'production' }],
        nodes: [],
        hosts: [],
        networks: [],
        dnsZones: [],
      },
      layout: {},
    });
    expect(parseProject(project).ok).toBe(true);
  });
});
