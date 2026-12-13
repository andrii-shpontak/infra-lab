import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../counterRandom';
import { deriveEdges } from '../graph/edges';
import type { InfraGraph, InfraNode } from '../model/types';
import { first, graphOf, graphWithHosts, PRODUCTION_ID } from '../testing';
import { generateProject } from './generate';
import { importCompose } from './importCompose';
import { proxyProject } from './testProjects';
import type { ComposeImportResult } from './types';

function importInto(
  graph: InfraGraph,
  yamlText: string,
  hostId: string | null = null,
): ComposeImportResult {
  const result = importCompose(graph, yamlText, PRODUCTION_ID, { hostId }, createCounterRandom());
  if ('error' in result) throw new Error(result.error);
  return result;
}

function byName(graph: InfraGraph, name: string): InfraNode {
  const node = graph.nodes.find((candidate) => candidate.name === name);
  if (node === undefined) throw new Error(`${name} expected`);
  return node;
}

const STACK = `
services:
  db:
    image: postgres:16-alpine
    environment:
      POSTGRES_PASSWORD: hunter2
      POSTGRES_USER: app
    volumes:
      - pgdata:/var/lib/postgresql/data
    ports:
      - "127.0.0.1:5433:5432"
  cache:
    image: valkey/valkey:8
  api:
    image: ghcr.io/acme/api:1.2
    command: ["node", "server.js"]
    depends_on: [db]
    labels:
      team: platform
    environment:
      DATABASE_URL: postgres://app:\${DB_PASSWORD}@db:5432/app
      REDIS_HOST: cache
      PORT: "3000"
      PRICE: costs $$5
      JWT_SECRET: abc
    ports:
      - "8080:3000"
      - target: 9000
        published: 9001
        protocol: udp
    networks: [backend]
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:3000/health"]
      interval: 1m30s
    deploy:
      replicas: 3
      resources:
        limits:
          cpus: "1.5"
          memory: 1g
`;

describe('importCompose', () => {
  it('maps images to node kinds, variables, ports and edges', () => {
    const graph = graphOf();
    const result = importInto(graph, STACK);
    expect(result.nodeIds).toHaveLength(3);

    const db = byName(graph, 'db');
    expect(db).toMatchObject({ kind: 'database', engine: 'postgres', version: '16-alpine' });
    expect(db.kind === 'database' && db.volume).toEqual({ sizeGb: 10 });
    expect(db.listen).toEqual([{ address: '0.0.0.0', port: 5432, protocol: 'tcp' }]);

    expect(byName(graph, 'cache')).toMatchObject({ kind: 'database', engine: 'redis' });

    const api = byName(graph, 'api');
    expect(api).toMatchObject({
      kind: 'app',
      source: { type: 'image', image: 'ghcr.io/acme/api:1.2' },
      startCommand: 'node server.js',
      replicas: 3,
      healthcheck: { path: '/health', intervalSec: 90 },
      resources: { cpu: 1.5, memoryMb: 1024 },
    });
    expect(api.variables).toEqual([
      {
        key: 'DATABASE_URL',
        value: 'postgres://app:${DB_PASSWORD}@${{db.HOST}}:5432/app',
        secret: false,
      },
      { key: 'REDIS_HOST', value: '${{cache.HOST}}', secret: false },
      { key: 'PRICE', value: 'costs $5', secret: false },
      { key: 'JWT_SECRET', value: 'abc', secret: true },
    ]);
    expect(api.listen.map((l) => [l.port, l.protocol])).toEqual([[3000, 'http']]);

    const edges = deriveEdges(graph).map((edge) => [
      graph.nodes.find((n) => n.id === edge.sourceId)?.name,
      graph.nodes.find((n) => n.id === edge.targetId)?.name,
    ]);
    expect(edges).toEqual(
      expect.arrayContaining([
        ['api', 'db'],
        ['api', 'cache'],
      ]),
    );
    expect(db.variables.find((v) => v.key === 'POSTGRES_PASSWORD')?.secret).toBe(true);
  });

  it('lowers the peak memory with a small imported limit so the app does not OOM', () => {
    const graph = graphOf();
    importInto(
      graph,
      `
services:
  api:
    image: ghcr.io/acme/api:1.2
    deploy:
      resources:
        limits:
          memory: 128M
`,
    );
    const api = byName(graph, 'api');
    expect(api.kind === 'app' && api.resources.memoryMb).toBe(128);
    expect(api.kind === 'app' && api.performance.peakMemoryMb).toBe(64);
  });

  it('reports what it skipped or guessed', () => {
    const result = importInto(graphOf(), STACK);
    expect(result.notes).toEqual(
      expect.arrayContaining([
        'Skipped depends_on on api: the lab draws edges from variables.',
        'Skipped labels on api: the lab does not model it.',
        'Skipped PORT on api: the lab provides HOST and PORT itself.',
        'Set DATABASE_URL: it came from the compose interpolation ${DB_PASSWORD}.',
        'Imported valkey/valkey:8 as redis:8: the lab only models the stock image.',
      ]),
    );
  });

  it('places services on a server with their ports and networks', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    const host = first(hosts);
    importInto(graph, STACK, host.id);
    expect(host.dockerNetworks.map((network) => network.name)).toEqual(['default', 'backend']);
    const api = byName(graph, 'api');
    expect(api.placement).toMatchObject({
      hostId: host.id,
      publish: [
        { hostAddress: '0.0.0.0', hostPort: 8080, containerPort: 3000, protocol: 'tcp' },
        { hostAddress: '0.0.0.0', hostPort: 9001, containerPort: 9000, protocol: 'udp' },
      ],
    });
    const backend = host.dockerNetworks.find((network) => network.name === 'backend');
    expect(api.placement?.dockerNetworkIds).toEqual([backend?.id]);
    expect(byName(graph, 'db').placement?.publish[0]).toMatchObject({
      hostAddress: '127.0.0.1',
      hostPort: 5433,
    });
  });

  it('imports a service with a build as a repo app', () => {
    const graph = graphOf();
    const result = importInto(
      graph,
      `services:\n  web:\n    image: nginx:alpine\n    build:\n      context: ./web\n      dockerfile: Dockerfile.prod\n`,
    );
    expect(byName(graph, 'web')).toMatchObject({
      kind: 'app',
      source: { type: 'repo', repo: './web', dockerfile: 'Dockerfile.prod' },
    });
    expect(result.notes.some((note) => note.startsWith('web builds from ./web'))).toBe(true);
  });

  it('imports a proxy image without routes and says so', () => {
    const graph = graphOf();
    const result = importInto(
      graph,
      `services:\n  edge:\n    image: caddy:2-alpine\n    ports: ["80:80"]\n`,
    );
    expect(byName(graph, 'edge')).toMatchObject({ kind: 'proxy', engine: 'caddy', routes: [] });
    expect(result.notes.some((note) => note.startsWith('Routes of edge'))).toBe(true);
  });

  it('reads the list form of environment', () => {
    const graph = graphOf();
    importInto(
      graph,
      `services:\n  app:\n    image: node:22\n    environment:\n      - NODE_ENV=production\n      - API_TOKEN=a=b\n      - EMPTY\n`,
    );
    expect(byName(graph, 'app').variables).toEqual([
      { key: 'NODE_ENV', value: 'production', secret: false },
      { key: 'API_TOKEN', value: 'a=b', secret: true },
      { key: 'EMPTY', value: '', secret: false },
    ]);
  });

  it('makes names valid and unique inside the environment', () => {
    const graph = graphOf();
    importInto(graph, `services:\n  My_API:\n    image: node:22\n`);
    importInto(graph, `services:\n  my-api:\n    image: node:22\n`);
    expect(graph.nodes.map((node) => node.name)).toEqual(['my-api', 'my-api-2']);
  });

  it('rejects files that are not compose files', () => {
    const random = createCounterRandom();
    const options = { hostId: null };
    for (const text of ['just text', '- a\n- b', 'services: {}', 'a: [', 'version: "3"']) {
      const result = importCompose(graphOf(), text, PRODUCTION_ID, options, random);
      expect('error' in result).toBe(true);
    }
  });

  it('round-trips what generateProject wrote', () => {
    const project = proxyProject('caddy');
    const compose = generateProject(project).files.find(
      (file) => file.path === 'servers/hetzner/production/docker-compose.yml',
    );
    const graph = graphOf();
    importInto(graph, compose?.content ?? '');
    const original = project.graph.nodes.filter((node) => node.kind !== 'proxy');
    expect(graph.nodes.map((n) => n.name).sort()).toEqual(
      [...project.graph.nodes.map((n) => n.name)].sort(),
    );
    for (const node of original) {
      const imported = byName(graph, node.name);
      expect(imported.kind).toBe(node.kind);
      if (node.kind === 'app' && imported.kind === 'app') {
        expect(imported.source).toEqual(node.source);
        expect(imported.replicas).toBe(node.replicas);
        expect(imported.startCommand).toBe(node.startCommand);
        expect(imported.healthcheck).toEqual(node.healthcheck);
      }
      if (node.kind === 'database' && imported.kind === 'database') {
        expect(imported.engine).toBe(node.engine);
        expect(imported.version).toBe(node.version);
      }
      const literal = node.variables.filter((v) => !v.secret && !v.value.includes('${{'));
      for (const variable of literal) {
        expect(imported.variables.find((v) => v.key === variable.key)?.value).toBe(variable.value);
      }
      expect(imported.variables.map((v) => v.key)).toEqual(node.variables.map((v) => v.key));
    }
  });

  describe('logging', () => {
    const importApi = (logging: string) => {
      const graph = graphOf();
      const result = importInto(
        graph,
        `services:\n  api:\n    image: ghcr.io/acme/api:1\n${logging}`,
      );
      const api = byName(graph, 'api');
      if (api.kind !== 'app') throw new Error('app expected');
      return { api, result };
    };

    it('reads max-size and max-file from the json-file options', () => {
      const { api, result } = importApi(
        '    logging:\n      driver: json-file\n      options:\n        max-size: "10m"\n        max-file: "3"\n',
      );
      expect(api.logging).toEqual({ maxSizeMb: 10, maxFiles: 3 });
      expect(result.notes.join('\n')).not.toContain('logging');
    });

    it('defaults max-file to 1 like Docker and leaves logging off without options', () => {
      expect(
        importApi('    logging:\n      options:\n        max-size: 50m\n').api.logging,
      ).toEqual({ maxSizeMb: 50, maxFiles: 1 });
      expect(importApi('    restart: always\n').api.logging).toBeNull();
    });

    it('notes a driver the lab does not model', () => {
      const { api, result } = importApi('    logging:\n      driver: syslog\n      options: {}\n');
      expect(api.logging).toBeNull();
      expect(result.notes.join('\n')).toContain('only the json-file driver');
    });

    it('round-trips through the generator', () => {
      const project = proxyProject('caddy');
      const original = project.graph.nodes.find((node) => node.name === 'api');
      if (original?.kind !== 'app') throw new Error('api expected');
      original.logging = { maxSizeMb: 25, maxFiles: 4 };
      const compose = generateProject(project).files.find(
        (file) => file.path === 'servers/hetzner/production/docker-compose.yml',
      );
      const graph = graphOf();
      importInto(graph, compose?.content ?? '');
      const imported = byName(graph, 'api');
      expect(imported.kind === 'app' && imported.logging).toEqual({ maxSizeMb: 25, maxFiles: 4 });
    });
  });
});
