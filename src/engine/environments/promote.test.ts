import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../counterRandom';
import type { AppNode, InfraGraph, InfraNode, ProxyNode } from '../model/types';
import { PRODUCTION_ID, productionStack, variable } from '../testing';
import { diffEnvironments } from './diff';
import { addEnvironment } from './environments';
import { findNodeByName, nodesIn } from './helpers';
import { promoteChanges } from './promote';

function twoEnvironments() {
  const stack = productionStack();
  const result = addEnvironment(
    stack.graph,
    { name: 'staging', tier: 'staging', cloneFrom: PRODUCTION_ID, placement: 'same-servers' },
    stack.random,
  );
  if ('error' in result) throw new Error(result.error);
  return { ...stack, stagingId: result.environmentId };
}

const node = (graph: InfraGraph, environmentId: string, name: string): InfraNode => {
  const found = findNodeByName(graph, environmentId, name);
  if (found === undefined) throw new Error(`${name} expected`);
  return found;
};

const appNode = (graph: InfraGraph, environmentId: string, name: string): AppNode => {
  const found = node(graph, environmentId, name);
  if (found.kind !== 'app') throw new Error('app expected');
  return found;
};

const proxyNode = (graph: InfraGraph, environmentId: string, name: string): ProxyNode => {
  const found = node(graph, environmentId, name);
  if (found.kind !== 'proxy') throw new Error('proxy expected');
  return found;
};

/** Promotes everything the diff marks recommended, like a freshly opened dialog would. */
const promoteRecommended = (stack: ReturnType<typeof twoEnvironments>) => {
  const ids = diffEnvironments(stack.graph, stack.stagingId, PRODUCTION_ID)
    .changes.filter((c) => c.recommended)
    .map((c) => c.id);
  return promoteChanges(stack.graph, stack.stagingId, PRODUCTION_ID, ids, stack.random);
};

describe('promoteChanges', () => {
  it('applies a field from the source to the target', () => {
    const stack = twoEnvironments();
    appNode(stack.graph, stack.stagingId, 'api').source = { type: 'image', image: 'api:2' };
    const result = promoteChanges(
      stack.graph,
      stack.stagingId,
      PRODUCTION_ID,
      ['api:source'],
      stack.random,
    );
    expect(result).toEqual({ applied: 1, notes: [] });
    expect(appNode(stack.graph, PRODUCTION_ID, 'api').source).toEqual({
      type: 'image',
      image: 'api:2',
    });
  });

  it('promotes performance, autoscaling, release and load balancing', () => {
    const stack = twoEnvironments();
    const api = appNode(stack.graph, stack.stagingId, 'api');
    api.performance = {
      ...api.performance,
      cpuMsPerRequest: 40,
      dbQueriesPerRequest: 3,
      dbPoolSize: 4,
    };
    api.autoscaling = { min: 1, max: 5, targetCpuPercent: 60 };
    api.release = { strategy: 'canary', migration: 'breaking' };
    const edge = proxyNode(stack.graph, stack.stagingId, 'caddy');
    edge.loadBalancing = { policy: 'ip-hash', healthChecks: 'active' };
    const db = node(stack.graph, stack.stagingId, 'postgres');
    if (db.kind !== 'database') throw new Error('database expected');
    db.performance = { queryMs: 9, maxConnections: 50 };
    const ids = [
      'api:performance',
      'api:autoscaling',
      'api:release',
      'caddy:loadBalancing',
      'postgres:performance',
    ];
    const result = promoteChanges(stack.graph, stack.stagingId, PRODUCTION_ID, ids, stack.random);
    expect(result.applied).toBe(5);
    const prod = appNode(stack.graph, PRODUCTION_ID, 'api');
    expect(prod.performance).toEqual(api.performance);
    expect(prod.autoscaling).toEqual(api.autoscaling);
    expect(prod.release).toEqual(api.release);
    expect(prod.autoscaling).not.toBe(api.autoscaling);
    expect(proxyNode(stack.graph, PRODUCTION_ID, 'caddy').loadBalancing).toEqual(
      edge.loadBalancing,
    );
    const prodDb = node(stack.graph, PRODUCTION_ID, 'postgres');
    expect(prodDb.kind === 'database' && prodDb.performance).toEqual({
      queryMs: 9,
      maxConnections: 50,
    });
  });

  it('copies peak memory, log volume, log rotation and backups', () => {
    const stack = twoEnvironments();
    const api = appNode(stack.graph, stack.stagingId, 'api');
    api.performance = { ...api.performance, peakMemoryMb: 700, logMbPerDay: 90 };
    api.logging = { maxSizeMb: 10, maxFiles: 3 };
    const db = node(stack.graph, stack.stagingId, 'postgres');
    if (db.kind !== 'database') throw new Error('database expected');
    db.backup = { schedule: 'hourly', destination: 'object-storage', retentionDays: 7 };
    const ids = ['api:performance', 'api:logging', 'postgres:backup'];
    const result = promoteChanges(stack.graph, stack.stagingId, PRODUCTION_ID, ids, stack.random);
    expect(result.applied).toBe(3);
    const prod = appNode(stack.graph, PRODUCTION_ID, 'api');
    expect(prod.performance).toMatchObject({ peakMemoryMb: 700, logMbPerDay: 90 });
    expect(prod.logging).toEqual({ maxSizeMb: 10, maxFiles: 3 });
    expect(prod.logging).not.toBe(api.logging);
    const prodDb = node(stack.graph, PRODUCTION_ID, 'postgres');
    expect(prodDb.kind === 'database' && prodDb.backup).toEqual(db.backup);
    expect(diffEnvironments(stack.graph, stack.stagingId, PRODUCTION_ID).changes).toEqual([]);
  });

  it('applies every kind of simple field', () => {
    const stack = twoEnvironments();
    const api = appNode(stack.graph, stack.stagingId, 'api');
    api.startCommand = 'node a.js';
    api.replicas = 3;
    api.healthcheck = { path: '/up', intervalSec: 5 };
    api.resources = { cpu: 2, memoryMb: 2048 };
    api.listen = [{ address: '0.0.0.0', port: 8080, protocol: 'http' }];
    const db = node(stack.graph, stack.stagingId, 'postgres');
    if (db.kind !== 'database') throw new Error('database expected');
    db.version = '16';
    db.volume = null;
    const diff = diffEnvironments(stack.graph, stack.stagingId, PRODUCTION_ID);
    const result = promoteChanges(
      stack.graph,
      stack.stagingId,
      PRODUCTION_ID,
      diff.changes.map((c) => c.id),
      stack.random,
    );
    expect(result.applied).toBe(diff.changes.length);
    expect(diffEnvironments(stack.graph, stack.stagingId, PRODUCTION_ID).changes).toEqual([]);
    const target = appNode(stack.graph, PRODUCTION_ID, 'api');
    expect(target.healthcheck).not.toBe(api.healthcheck);
    expect(target.resources).not.toBe(api.resources);
  });

  it('ignores unknown and non-promotable ids and does not count them', () => {
    const stack = twoEnvironments();
    const api = appNode(stack.graph, stack.stagingId, 'api');
    api.variables = [variable('JWT_SECRET', 'stage-only', true)];
    const production = appNode(stack.graph, PRODUCTION_ID, 'api');
    const before = JSON.stringify(production);
    const result = promoteChanges(
      stack.graph,
      stack.stagingId,
      PRODUCTION_ID,
      ['api:variables.JWT_SECRET', 'ghost:source', 'nope'],
      stack.random,
    );
    expect(result).toEqual({ applied: 0, notes: [] });
    expect(JSON.stringify(production)).toBe(before);
  });

  it('never copies a secret value', () => {
    const stack = twoEnvironments();
    appNode(stack.graph, stack.stagingId, 'api').variables.push(
      variable('API_TOKEN', 'stage-token', true),
    );
    const result = promoteChanges(
      stack.graph,
      stack.stagingId,
      PRODUCTION_ID,
      ['api:variables.API_TOKEN'],
      stack.random,
    );
    expect(result).toEqual({
      applied: 1,
      notes: ["Set production/api.API_TOKEN: secrets aren't promoted."],
    });
    const copied = appNode(stack.graph, PRODUCTION_ID, 'api').variables.find(
      (v) => v.key === 'API_TOKEN',
    );
    expect(copied).toEqual({ key: 'API_TOKEN', value: '', secret: true });
    expect(
      JSON.stringify(stack.graph.nodes.filter((n) => n.environmentId === PRODUCTION_ID)),
    ).not.toContain('stage-token');
  });

  it('adds, updates and removes variables', () => {
    const stack = twoEnvironments();
    const staging = appNode(stack.graph, stack.stagingId, 'api');
    staging.variables = [variable('NEW', 'n'), variable('URL', 'stage')];
    appNode(stack.graph, PRODUCTION_ID, 'api').variables = [
      variable('OLD', 'o'),
      variable('URL', 'prod'),
    ];
    const result = promoteChanges(
      stack.graph,
      stack.stagingId,
      PRODUCTION_ID,
      ['api:variables.NEW', 'api:variables.OLD', 'api:variables.URL'],
      stack.random,
    );
    expect(result.applied).toBe(3);
    expect(appNode(stack.graph, PRODUCTION_ID, 'api').variables).toEqual([
      variable('URL', 'stage'),
      variable('NEW', 'n'),
    ]);
  });

  describe('add-node', () => {
    it('copies the service undeployed, with empty secrets, and says what is left to do', () => {
      const stack = twoEnvironments();
      const worker: AppNode = {
        ...appNode(stack.graph, stack.stagingId, 'api'),
        id: 'worker-staging',
        name: 'worker',
        variables: [variable('MODE', 'fast'), variable('API_TOKEN', 'secret-value', true)],
      };
      stack.graph.nodes.push(worker);
      const before = nodesIn(stack.graph, PRODUCTION_ID).length;
      const result = promoteChanges(
        stack.graph,
        stack.stagingId,
        PRODUCTION_ID,
        ['worker'],
        stack.random,
      );
      expect(result).toEqual({
        applied: 1,
        notes: [
          "Place production/worker on a server: it isn't deployed yet.",
          "Set production/worker.API_TOKEN: secrets aren't promoted.",
        ],
      });
      expect(nodesIn(stack.graph, PRODUCTION_ID)).toHaveLength(before + 1);
      const copy = appNode(stack.graph, PRODUCTION_ID, 'worker');
      expect(copy.id).not.toBe(worker.id);
      expect(copy.placement).toBeNull();
      expect(copy.variables).toEqual([
        variable('MODE', 'fast'),
        { key: 'API_TOKEN', value: '', secret: true },
      ]);
      expect(worker.variables[1]?.value).toBe('secret-value');
    });

    it('points the routes of a new proxy at services of the target, including ones created by the same promote', () => {
      const stack = twoEnvironments();
      const staging = stack.stagingId;
      const gateway: ProxyNode = {
        ...proxyNode(stack.graph, staging, 'caddy'),
        id: 'gw',
        name: 'gateway',
      };
      const web: AppNode = { ...appNode(stack.graph, staging, 'api'), id: 'web-s', name: 'web' };
      gateway.routes = [
        { id: 'r1', host: 'a.example.com', pathPrefix: '/', targetId: web.id, targetPort: 3000 },
        {
          id: 'r2',
          host: 'b.example.com',
          pathPrefix: '/api',
          targetId: node(stack.graph, staging, 'api').id,
          targetPort: 3000,
        },
      ];
      stack.graph.nodes.push(gateway, web);
      const result = promoteChanges(
        stack.graph,
        staging,
        PRODUCTION_ID,
        ['gateway', 'web'],
        stack.random,
      );
      expect(result.applied).toBe(2);
      const copy = proxyNode(stack.graph, PRODUCTION_ID, 'gateway');
      expect(copy.routes.map((r) => r.targetId)).toEqual([
        node(stack.graph, PRODUCTION_ID, 'web').id,
        node(stack.graph, PRODUCTION_ID, 'api').id,
      ]);
      expect(copy.routes.map((r) => r.id)).not.toContain('r1');
    });

    it('skips a route whose target does not exist in the target environment', () => {
      const stack = twoEnvironments();
      const staging = stack.stagingId;
      const web: AppNode = { ...appNode(stack.graph, staging, 'api'), id: 'web-s', name: 'web' };
      const gateway: ProxyNode = {
        ...proxyNode(stack.graph, staging, 'caddy'),
        id: 'gw',
        name: 'gateway',
        routes: [
          { id: 'r1', host: 'a.example.com', pathPrefix: '/', targetId: web.id, targetPort: 3000 },
        ],
      };
      stack.graph.nodes.push(gateway, web);
      const result = promoteChanges(stack.graph, staging, PRODUCTION_ID, ['gateway'], stack.random);
      expect(result.notes).toContain(
        'Skipped route a.example.com/: production has no service named web.',
      );
      expect(proxyNode(stack.graph, PRODUCTION_ID, 'gateway').routes).toEqual([]);
    });
  });

  it('removes a service and the routes other services had to it', () => {
    const stack = twoEnvironments();
    stack.graph.nodes = stack.graph.nodes.filter(
      (n) => !(n.environmentId === stack.stagingId && n.name === 'api'),
    );
    const result = promoteChanges(
      stack.graph,
      stack.stagingId,
      PRODUCTION_ID,
      ['api'],
      stack.random,
    );
    expect(result.applied).toBe(1);
    expect(findNodeByName(stack.graph, PRODUCTION_ID, 'api')).toBeUndefined();
    expect(proxyNode(stack.graph, PRODUCTION_ID, 'caddy').routes).toEqual([]);
  });

  it('promotes routes by service name into the target', () => {
    const stack = twoEnvironments();
    const caddy = proxyNode(stack.graph, stack.stagingId, 'caddy');
    const route = caddy.routes[0];
    if (route === undefined) throw new Error('route expected');
    caddy.routes = [{ ...route, host: 'api.stage.example.com' }];
    const result = promoteChanges(
      stack.graph,
      stack.stagingId,
      PRODUCTION_ID,
      ['caddy:routes'],
      stack.random,
    );
    expect(result).toEqual({ applied: 1, notes: [] });
    const promoted = proxyNode(stack.graph, PRODUCTION_ID, 'caddy').routes;
    expect(promoted.map((r) => [r.host, r.targetId])).toEqual([
      ['api.stage.example.com', node(stack.graph, PRODUCTION_ID, 'api').id],
    ]);
    expect(promoted[0]?.id).not.toBe(route.id);
  });

  it('never touches placement, even when asked', () => {
    const stack = twoEnvironments();
    node(stack.graph, stack.stagingId, 'api').placement = null;
    const before = JSON.stringify(node(stack.graph, PRODUCTION_ID, 'api').placement);
    const result = promoteChanges(
      stack.graph,
      stack.stagingId,
      PRODUCTION_ID,
      ['api:placement'],
      stack.random,
    );
    expect(result.applied).toBe(0);
    expect(JSON.stringify(node(stack.graph, PRODUCTION_ID, 'api').placement)).toBe(before);
  });

  it('promoting the recommended changes leaves only the deliberately kept differences', () => {
    const stack = twoEnvironments();
    appNode(stack.graph, stack.stagingId, 'api').source = { type: 'image', image: 'api:9' };
    appNode(stack.graph, stack.stagingId, 'api').replicas = 4;
    const result = promoteRecommended(stack);
    expect(result.applied).toBe(1);
    expect(
      diffEnvironments(stack.graph, stack.stagingId, PRODUCTION_ID).changes.map((c) => c.id),
    ).toEqual(['api:replicas']);
  });

  it('does not touch the source environment', () => {
    const stack = twoEnvironments();
    appNode(stack.graph, stack.stagingId, 'api').variables.push(variable('NEW', 'n'));
    const before = JSON.stringify(nodesIn(stack.graph, stack.stagingId));
    promoteChanges(
      stack.graph,
      stack.stagingId,
      PRODUCTION_ID,
      ['api:variables.NEW'],
      createCounterRandom(),
    );
    expect(JSON.stringify(nodesIn(stack.graph, stack.stagingId))).toBe(before);
  });
});
