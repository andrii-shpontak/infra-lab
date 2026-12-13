import { describe, expect, it } from 'vitest';
import type { AppNode, InfraGraph, InfraNode } from '../model/types';
import { PRODUCTION_ID, productionStack, variable } from '../testing';
import { addEnvironment } from './environments';
import { diffEnvironments } from './diff';
import { findNodeByName } from './helpers';

/** production plus a staging copy on its own servers; the staging side is the "source" in the tests. */
function twoEnvironments(placement: 'new-servers' | 'same-servers' | 'none' = 'new-servers') {
  const stack = productionStack();
  const result = addEnvironment(
    stack.graph,
    { name: 'staging', tier: 'staging', cloneFrom: PRODUCTION_ID, placement },
    stack.random,
  );
  if ('error' in result) throw new Error(result.error);
  return { ...stack, stagingId: result.environmentId };
}

const staged = (graph: InfraGraph, environmentId: string, name: string): InfraNode => {
  const node = findNodeByName(graph, environmentId, name);
  if (node === undefined) throw new Error(`${name} expected`);
  return node;
};

const stagedApp = (graph: InfraGraph, environmentId: string, name: string): AppNode => {
  const node = staged(graph, environmentId, name);
  if (node.kind !== 'app') throw new Error('app expected');
  return node;
};

describe('diffEnvironments', () => {
  it('is empty for identical environments', () => {
    const { graph, stagingId } = twoEnvironments('same-servers');
    expect(diffEnvironments(graph, stagingId, PRODUCTION_ID).changes).toEqual([]);
    expect(diffEnvironments(graph, PRODUCTION_ID, PRODUCTION_ID).changes).toEqual([]);
  });

  it('only differs by placement right after a copy onto new servers', () => {
    const { graph, stagingId } = twoEnvironments();
    const changes = diffEnvironments(graph, stagingId, PRODUCTION_ID).changes;
    expect(changes.map((c) => c.id)).toEqual([
      'api:placement',
      'caddy:placement',
      'postgres:placement',
    ]);
    expect(changes.every((c) => !c.promotable && !c.recommended)).toBe(true);
    expect(changes[0]).toMatchObject({
      label: 'Placement',
      sourceValue: 'hetzner-staging (default)',
      targetValue: 'hetzner (default)',
      note: 'Each environment is placed on its servers separately.',
    });
  });

  it('shows "not deployed" for an undeployed side', () => {
    const { graph, stagingId } = twoEnvironments('none');
    const placement = diffEnvironments(graph, stagingId, PRODUCTION_ID).changes.find(
      (c) => c.id === 'api:placement',
    );
    expect(placement).toMatchObject({
      sourceValue: 'not deployed',
      targetValue: 'hetzner (default)',
    });
  });

  it('a service only in the source is a recommended add', () => {
    const { graph, stagingId } = twoEnvironments('same-servers');
    const worker = { ...stagedApp(graph, stagingId, 'api'), id: 'w', name: 'worker' };
    graph.nodes.push(worker);
    const change = diffEnvironments(graph, stagingId, PRODUCTION_ID).changes[0];
    expect(change).toEqual({
      id: 'worker',
      nodeName: 'worker',
      kind: 'add-node',
      field: null,
      label: 'Add worker',
      sourceValue: 'app node:22-alpine',
      targetValue: null,
      secret: false,
      promotable: true,
      recommended: true,
      note: null,
    });
  });

  it('a service only in the target is a promotable but not recommended removal', () => {
    const { graph, stagingId } = twoEnvironments('same-servers');
    graph.nodes = graph.nodes.filter(
      (n) => !(n.environmentId === stagingId && n.name === 'postgres'),
    );
    const change = diffEnvironments(graph, stagingId, PRODUCTION_ID).changes[0];
    expect(change).toMatchObject({
      id: 'postgres',
      kind: 'remove-node',
      sourceValue: null,
      targetValue: 'postgres 17',
      promotable: true,
      recommended: false,
      note: 'Promoting removes it from production.',
    });
  });

  it('different kinds under one name are a single non-promotable change', () => {
    const { graph, stagingId } = twoEnvironments('same-servers');
    const index = graph.nodes.findIndex(
      (n) => n.environmentId === stagingId && n.name === 'postgres',
    );
    const old = graph.nodes[index];
    if (old === undefined) throw new Error('postgres expected');
    graph.nodes[index] = { ...stagedApp(graph, stagingId, 'api'), id: old.id, name: 'postgres' };
    const changes = diffEnvironments(graph, stagingId, PRODUCTION_ID).changes;
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      id: 'postgres:source',
      kind: 'set-field',
      field: 'source',
      sourceValue: 'app node:22-alpine',
      targetValue: 'postgres 17',
      promotable: false,
      recommended: false,
      note: 'Different kinds of service share this name; rename one of them.',
    });
  });

  describe('resource fields', () => {
    it('shows peak memory and log volume as part of performance', () => {
      const { graph, stagingId } = twoEnvironments('same-servers');
      const api = stagedApp(graph, stagingId, 'api');
      api.performance = { ...api.performance, peakMemoryMb: 600, logMbPerDay: 400 };
      const change = diffEnvironments(graph, stagingId, PRODUCTION_ID).changes.find(
        (c) => c.id === 'api:performance',
      );
      expect(change?.sourceValue).toContain('peak 600 MB · 400 MB logs/day');
      expect(change?.targetValue).toContain('peak 256 MB · 20 MB logs/day');
    });

    it('diffs log rotation and backups', () => {
      const { graph, stagingId } = twoEnvironments('same-servers');
      stagedApp(graph, stagingId, 'api').logging = { maxSizeMb: 10, maxFiles: 3 };
      const db = staged(graph, stagingId, 'postgres');
      if (db.kind !== 'database') throw new Error('database expected');
      db.backup = { schedule: 'hourly', destination: 'object-storage', retentionDays: 7 };
      const changes = diffEnvironments(graph, stagingId, PRODUCTION_ID).changes;
      expect(changes.find((c) => c.id === 'api:logging')).toMatchObject({
        label: 'Log rotation',
        sourceValue: '3 × 10 MB',
        targetValue: 'unbounded',
        promotable: true,
      });
      expect(changes.find((c) => c.id === 'postgres:backup')).toMatchObject({
        label: 'Backups',
        sourceValue: 'hourly to object-storage, 7 days',
        targetValue: 'none',
        promotable: true,
      });
    });
  });

  describe('runtime fields', () => {
    it('diffs performance, autoscaling, release and load balancing with display text', () => {
      const { graph, stagingId } = twoEnvironments('same-servers');
      const api = stagedApp(graph, stagingId, 'api');
      api.performance = {
        ...api.performance,
        cpuMsPerRequest: 30,
        dbQueriesPerRequest: 1,
        dbPoolSize: 5,
      };
      api.autoscaling = { min: 2, max: 6, targetCpuPercent: 70 };
      api.release = { strategy: 'rolling', migration: 'expand-contract' };
      const edge = staged(graph, stagingId, 'caddy');
      if (edge.kind !== 'proxy') throw new Error('proxy expected');
      edge.loadBalancing = { policy: 'round-robin', healthChecks: 'passive' };
      const db = staged(graph, stagingId, 'postgres');
      if (db.kind !== 'database') throw new Error('database expected');
      db.performance = { queryMs: 8, maxConnections: 200 };
      const changes = diffEnvironments(graph, stagingId, PRODUCTION_ID).changes;
      const pick = (id: string) => changes.find((c) => c.id === id);
      expect(pick('api:performance')).toMatchObject({
        sourceValue: '30 ms CPU · 1 query · pool 5 · peak 256 MB · 20 MB logs/day',
        targetValue: '20 ms CPU · 2 queries · pool 10 · peak 256 MB · 20 MB logs/day',
        promotable: true,
        recommended: false,
        note: 'Usually sized per environment.',
      });
      expect(pick('api:autoscaling')).toMatchObject({
        sourceValue: '2–6 at 70% CPU',
        targetValue: 'off',
        recommended: false,
      });
      expect(pick('api:release')).toMatchObject({
        sourceValue: 'rolling · expand-contract',
        targetValue: 'recreate · none',
        promotable: true,
        recommended: true,
        note: null,
      });
      expect(pick('caddy:loadBalancing')).toMatchObject({
        sourceValue: 'round-robin · passive',
        targetValue: 'round-robin · none',
        recommended: true,
      });
      expect(pick('postgres:performance')).toMatchObject({
        sourceValue: '8 ms/query · 200 connections',
        recommended: false,
      });
    });
  });

  describe('fields', () => {
    it('recommends source, start command, healthcheck and listen differences', () => {
      const { graph, stagingId } = twoEnvironments('same-servers');
      const api = stagedApp(graph, stagingId, 'api');
      api.source = { type: 'image', image: 'ghcr.io/acme/api:1.4' };
      api.startCommand = 'node server.js';
      api.healthcheck = { path: '/health', intervalSec: 10 };
      api.listen = [{ address: '0.0.0.0', port: 4000, protocol: 'http' }];
      const changes = diffEnvironments(graph, stagingId, PRODUCTION_ID).changes.filter(
        (c) => c.nodeName === 'api' && !c.id.includes('variables'),
      );
      expect(
        changes.map((c) => [c.id, c.sourceValue, c.targetValue, c.recommended, c.note]),
      ).toEqual([
        ['api:source', 'ghcr.io/acme/api:1.4', 'node:22-alpine', true, null],
        ['api:startCommand', 'node server.js', 'image default', true, null],
        ['api:healthcheck', 'GET /health every 10s', 'none', true, null],
        ['api:listen', '0.0.0.0:4000 (http)', '0.0.0.0:3000 (http)', true, null],
      ]);
    });

    it('shows a repo source with its Dockerfile', () => {
      const { graph, stagingId } = twoEnvironments('same-servers');
      stagedApp(graph, stagingId, 'api').source = {
        type: 'repo',
        repo: 'acme/api',
        dockerfile: 'Dockerfile',
      };
      const change = diffEnvironments(graph, stagingId, PRODUCTION_ID).changes[0];
      expect(change?.sourceValue).toBe('acme/api (Dockerfile)');
    });

    it('does not recommend replicas and resources', () => {
      const { graph, stagingId } = twoEnvironments('same-servers');
      const api = stagedApp(graph, stagingId, 'api');
      api.replicas = 2;
      api.resources = { cpu: 1, memoryMb: 1024 };
      const changes = diffEnvironments(graph, stagingId, PRODUCTION_ID).changes;
      expect(
        changes.map((c) => [
          c.id,
          c.sourceValue,
          c.targetValue,
          c.promotable,
          c.recommended,
          c.note,
        ]),
      ).toEqual([
        ['api:replicas', '2 replicas', '1 replica', true, false, 'Usually sized per environment.'],
        [
          'api:resources',
          '1 CPU, 1024 MB',
          '0.5 CPU, 512 MB',
          true,
          false,
          'Usually sized per environment.',
        ],
      ]);
    });

    it('recommends engine, version and volume of a database', () => {
      const { graph, stagingId } = twoEnvironments('same-servers');
      const db = staged(graph, stagingId, 'postgres');
      if (db.kind !== 'database') throw new Error('database expected');
      db.engine = 'mysql';
      db.version = '8.4';
      db.volume = null;
      const changes = diffEnvironments(graph, stagingId, PRODUCTION_ID).changes;
      expect(changes.map((c) => [c.id, c.sourceValue, c.targetValue, c.recommended])).toEqual([
        ['postgres:engine', 'mysql', 'postgres', true],
        ['postgres:version', '8.4', '17', true],
        ['postgres:volume', 'none', '10 GB', true],
      ]);
    });

    it('compares routes as a set and does not recommend them', () => {
      const { graph, stagingId } = twoEnvironments('same-servers');
      const caddy = staged(graph, stagingId, 'caddy');
      if (caddy.kind !== 'proxy') throw new Error('proxy expected');
      const route = caddy.routes[0];
      if (route === undefined) throw new Error('route expected');
      caddy.routes = [
        { ...route, id: 'x', host: 'api.stage.example.com' },
        { ...route, id: 'y', host: 'web.stage.example.com' },
      ];
      const change = diffEnvironments(graph, stagingId, PRODUCTION_ID).changes[0];
      expect(change).toMatchObject({
        id: 'caddy:routes',
        sourceValue: 'api.stage.example.com/ → api:3000, web.stage.example.com/ → api:3000',
        targetValue: 'api.example.com/ → api:3000',
        promotable: true,
        recommended: false,
        note: 'Routes carry per-environment domains.',
      });
    });

    it('treats routes with the same content in another order as equal', () => {
      const { graph, stagingId } = twoEnvironments('same-servers');
      for (const environmentId of [stagingId, PRODUCTION_ID]) {
        const caddy = staged(graph, environmentId, 'caddy');
        if (caddy.kind !== 'proxy') throw new Error('proxy expected');
        const route = caddy.routes[0];
        if (route === undefined) throw new Error('route expected');
        caddy.routes = [
          { ...route, id: `a-${environmentId}`, host: 'a.example.com' },
          { ...route, id: `b-${environmentId}`, host: 'b.example.com' },
        ];
        if (environmentId === PRODUCTION_ID) caddy.routes.reverse();
      }
      expect(diffEnvironments(graph, stagingId, PRODUCTION_ID).changes).toEqual([]);
    });
  });

  describe('variables', () => {
    const withVariables = (staging: AppNode['variables'], production: AppNode['variables']) => {
      const stack = twoEnvironments('same-servers');
      stagedApp(stack.graph, stack.stagingId, 'api').variables = staging;
      stagedApp(stack.graph, PRODUCTION_ID, 'api').variables = production;
      return diffEnvironments(stack.graph, stack.stagingId, PRODUCTION_ID).changes;
    };

    it('a plain variable only in the source is recommended', () => {
      const [change] = withVariables([variable('LOG_LEVEL', 'debug')], []);
      expect(change).toMatchObject({
        id: 'api:variables.LOG_LEVEL',
        field: 'variables.LOG_LEVEL',
        kind: 'set-field',
        sourceValue: 'debug',
        targetValue: null,
        secret: false,
        promotable: true,
        recommended: true,
        note: null,
      });
    });

    it('a secret only in the source is recommended but its value is hidden', () => {
      const [change] = withVariables([variable('API_TOKEN', 'abc', true)], []);
      expect(change).toMatchObject({
        sourceValue: null,
        targetValue: null,
        secret: true,
        promotable: true,
        recommended: true,
        note: 'Copied without its value: set a production secret.',
      });
    });

    it('a variable only in the target is a not recommended removal', () => {
      const [change] = withVariables([], [variable('OLD', '1')]);
      expect(change).toMatchObject({
        sourceValue: null,
        targetValue: '1',
        promotable: true,
        recommended: false,
        note: 'Promoting removes it from production.',
      });
    });

    it('differing plain values are promotable but not recommended and keep the raw ${{}} text', () => {
      const [change] = withVariables(
        [variable('URL', 'https://${{caddy.HOST}}/stage')],
        [variable('URL', 'https://example.com')],
      );
      expect(change).toMatchObject({
        sourceValue: 'https://${{caddy.HOST}}/stage',
        targetValue: 'https://example.com',
        promotable: true,
        recommended: false,
        note: 'Values usually differ per environment (domains, URLs).',
      });
    });

    it('differing secret values are not promotable and never carry a value', () => {
      const [change] = withVariables(
        [variable('JWT_SECRET', 'stage', true)],
        [variable('JWT_SECRET', 'prod', true)],
      );
      expect(change).toMatchObject({
        sourceValue: null,
        targetValue: null,
        secret: true,
        promotable: false,
        recommended: false,
        note: 'Secrets are set per environment.',
      });
      expect(JSON.stringify(change)).not.toMatch(/stage|prod"/);
    });

    it('a secret on only one side of a differing pair still counts as a secret', () => {
      const [change] = withVariables([variable('K', 'a')], [variable('K', 'b', true)]);
      expect(change).toMatchObject({ secret: true, promotable: false, sourceValue: null });
    });

    it('equal values are no change, secret or not', () => {
      expect(
        withVariables(
          [variable('A', '1'), variable('S', 'same', true)],
          [variable('A', '1'), variable('S', 'same', true)],
        ),
      ).toEqual([]);
    });

    it('orders changes by service name, then field order, then variable key', () => {
      const stack = twoEnvironments('same-servers');
      const api = stagedApp(stack.graph, stack.stagingId, 'api');
      api.replicas = 3;
      api.source = { type: 'image', image: 'x' };
      api.variables = [variable('Z', '1'), variable('A', '1')];
      stagedApp(stack.graph, PRODUCTION_ID, 'api').variables = [];
      const db = staged(stack.graph, stack.stagingId, 'postgres');
      if (db.kind !== 'database') throw new Error('database expected');
      db.version = '16';
      expect(
        diffEnvironments(stack.graph, stack.stagingId, PRODUCTION_ID).changes.map((c) => c.id),
      ).toEqual([
        'api:source',
        'api:replicas',
        'api:variables.A',
        'api:variables.Z',
        'postgres:version',
      ]);
    });
  });
});
