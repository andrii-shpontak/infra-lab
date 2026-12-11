import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../counterRandom';
import { deriveEdges } from '../graph/edges';
import { createNode } from '../graph/factories';
import { connect, renameNode } from '../graph/operations';
import { publishConflicts } from '../graph/validation';
import type { InfraGraph, InfraNode } from '../model/types';
import { reachabilityMatrix } from '../reachability/matrix';
import { suggestTargets, variableTargets } from '../reachability/suggest';
import { trace } from '../reachability/trace';
import {
  PRODUCTION_ID,
  STAGING_ID,
  app,
  database,
  fromService,
  graphWithStaging,
  inEnvironment,
  productionStack,
  variable,
} from '../testing';
import { resolveNodeVariables } from '../variables/resolve';
import { addEnvironment } from './environments';
import { findNodeByName } from './helpers';

function stackWithStaging(placement: 'same-servers' | 'new-servers' | 'none') {
  const stack = productionStack();
  const result = addEnvironment(
    stack.graph,
    { name: 'staging', tier: 'staging', cloneFrom: PRODUCTION_ID, placement },
    stack.random,
  );
  if ('error' in result) throw new Error(result.error);
  const at = (environmentId: string, name: string): InfraNode => {
    const node = findNodeByName(stack.graph, environmentId, name);
    if (node === undefined) throw new Error(`${name} expected`);
    return node;
  };
  return { ...stack, at, stagingId: result.environmentId };
}

describe('names are unique per environment', () => {
  it('createNode picks a free name among the services of its own environment', () => {
    const graph = graphWithStaging(app('app'));
    const random = createCounterRandom();
    expect(createNode({ kind: 'app' }, graph, random, STAGING_ID).name).toBe('app');
    expect(createNode({ kind: 'app' }, graph, random, PRODUCTION_ID).name).toBe('app-2');
    expect(createNode({ kind: 'app' }, graph, random, STAGING_ID).environmentId).toBe(STAGING_ID);
  });
});

describe('references resolve inside the environment of the referencing service', () => {
  const graph = graphWithStaging(
    app('api', [variable('DB', '${{db.URL}}')]),
    app('db', [variable('URL', 'pg://production-db')]),
    inEnvironment(app('api', [variable('DB', '${{db.URL}}')]), STAGING_ID, 'api-s'),
    inEnvironment(app('db', [variable('URL', 'pg://staging-db')]), STAGING_ID, 'db-s'),
  );
  const value = (id: string) => resolveNodeVariables(graph, id).find((v) => v.key === 'DB')?.value;

  it('picks the production db for production/api and the staging db for staging/api', () => {
    expect(value('api')).toBe('pg://production-db');
    expect(value('api-s')).toBe('pg://staging-db');
  });

  it('does not see a service that only exists in another environment', () => {
    const lonely = graphWithStaging(
      app('api', [variable('DB', '${{db.URL}}')]),
      inEnvironment(app('db', [variable('URL', 'pg://x')]), STAGING_ID, 'db-s'),
    );
    const resolved = resolveNodeVariables(lonely, 'api').find((v) => v.key === 'DB');
    expect(resolved?.problems).toEqual([{ kind: 'missing-node', ref: '${{db.URL}}' }]);
  });

  it('reference edges stay inside the environment', () => {
    expect(deriveEdges(graph).map((e) => `${e.sourceId}->${e.targetId}`)).toEqual([
      'api->db',
      'api-s->db-s',
    ]);
  });

  it('route edges may cross environments', () => {
    const caddy = {
      ...createNode(
        { kind: 'proxy', engine: 'caddy' },
        graph,
        createCounterRandom(),
        PRODUCTION_ID,
      ),
      id: 'caddy',
    };
    if (caddy.kind !== 'proxy') throw new Error('proxy expected');
    caddy.routes = [
      { id: 'r', host: 'stage.example.com', pathPrefix: '/', targetId: 'api-s', targetPort: 3000 },
    ];
    const crossing = { ...graph, nodes: [...graph.nodes, caddy] };
    expect(deriveEdges(crossing).filter((e) => e.kind === 'route')).toMatchObject([
      { sourceId: 'caddy', targetId: 'api-s' },
    ]);
  });
});

describe('operations stay inside one environment', () => {
  it('renameNode rewrites references only in its own environment', () => {
    const graph = graphWithStaging(
      app('api'),
      app('web', [variable('API', '${{api.HOST}}')]),
      inEnvironment(app('api'), STAGING_ID, 'api-s'),
      inEnvironment(app('web', [variable('API', '${{api.HOST}}')]), STAGING_ID, 'web-s'),
    );
    expect(renameNode(graph, 'api', 'backend').ok).toBe(true);
    const valueOf = (id: string) => graph.nodes.find((n) => n.id === id)?.variables[0]?.value;
    expect(valueOf('web')).toBe('${{backend.HOST}}');
    expect(valueOf('web-s')).toBe('${{api.HOST}}');
  });

  it('renameNode allows the name another environment already uses, and rejects its own', () => {
    const graph = graphWithStaging(
      app('api'),
      app('worker'),
      inEnvironment(app('web'), STAGING_ID, 'web-s'),
    );
    expect(renameNode(graph, 'worker', 'web').ok).toBe(true);
    expect(renameNode(graph, 'api', 'web')).toEqual({
      ok: false,
      reason: 'Another service is already named "web".',
    });
  });

  it('connect refuses services of different environments and explains why', () => {
    const graph = graphWithStaging(
      app('api'),
      inEnvironment(database('postgres'), STAGING_ID, 'pg-s'),
    );
    expect(connect(graph, 'api', 'pg-s', createCounterRandom())).toEqual({
      ok: false,
      reason:
        'production/api and staging/postgres are in different environments. Variable references resolve inside one environment, so connect services that share one.',
    });
    expect(graph.nodes[0]?.variables).toEqual(app('api').variables);
  });
});

describe('Docker DNS and environments', () => {
  it('prefers the container of the client environment when both are visible', () => {
    const { graph, at, stagingId } = stackWithStaging('same-servers');
    const request = fromService(at(stagingId, 'api'), 'tcp://postgres:5432');
    const result = trace(graph, request);
    expect(result.outcome).toEqual({
      kind: 'reached',
      target: { type: 'service', id: at(stagingId, 'postgres').id },
    });
    const fromProduction = trace(
      graph,
      fromService(at(PRODUCTION_ID, 'api'), 'tcp://postgres:5432'),
    );
    expect(fromProduction.outcome).toEqual({
      kind: 'reached',
      target: { type: 'service', id: at(PRODUCTION_ID, 'postgres').id },
    });
  });

  it('warns that Docker DNS returns both containers, right after the DNS hop', () => {
    const { graph, at, stagingId } = stackWithStaging('same-servers');
    const result = trace(graph, fromService(at(stagingId, 'api'), 'tcp://postgres:5432'));
    expect(result.hops.map((h) => `${h.layer}:${h.status}`)).toEqual([
      'client:pass',
      'docker-dns:pass',
      'docker-dns:warn',
      'container:pass',
    ]);
    expect(result.hops[2]).toEqual({
      layer: 'docker-dns',
      status: 'warn',
      title: 'postgres matches 2 containers',
      detail:
        "production/postgres and staging/postgres share Docker network default on hetzner. Docker's DNS returns every container with that name and the client picks one, so traffic can cross environments. Tracing staging/postgres.",
      fix: 'Give each environment its own Docker network on a shared server, the way Compose creates one per project.',
      docsUrl: 'https://docs.docker.com/engine/network/',
      at: { type: 'service', id: at(stagingId, 'postgres').id },
    });
  });

  it('does not warn when each environment has its own server', () => {
    const { graph, at, stagingId } = stackWithStaging('new-servers');
    const result = trace(graph, fromService(at(stagingId, 'api'), 'tcp://postgres:5432'));
    expect(result.hops.some((h) => h.status === 'warn')).toBe(false);
    expect(result.outcome).toMatchObject({
      kind: 'reached',
      target: { id: at(stagingId, 'postgres').id },
    });
  });

  it('does not warn when the name is unique', () => {
    const { graph, at, stagingId } = stackWithStaging('same-servers');
    const cache = { ...at(stagingId, 'api'), id: 'cache-s', name: 'cache' };
    graph.nodes.push(cache);
    const result = trace(graph, fromService(at(stagingId, 'api'), 'tcp://cache:3000'));
    expect(result.outcome.kind).toBe('reached');
    expect(result.hops.some((h) => h.title.includes('matches'))).toBe(false);
  });

  it('falls back to a visible container of another environment when the own one is out of sight', () => {
    const { graph, at, stagingId } = stackWithStaging('same-servers');
    const stagingPostgres = at(stagingId, 'postgres');
    if (stagingPostgres.placement === null) throw new Error('placement expected');
    stagingPostgres.placement = null;
    const result = trace(graph, fromService(at(stagingId, 'api'), 'tcp://postgres:5432'));
    expect(result.outcome).toMatchObject({
      kind: 'reached',
      target: { id: at(PRODUCTION_ID, 'postgres').id },
    });
    expect(result.hops.some((h) => h.status === 'warn')).toBe(false);
  });

  it('explains the failure about its own environment when nothing is visible', () => {
    const { graph, at, stagingId } = stackWithStaging('new-servers');
    const stagingApi = at(stagingId, 'api');
    const productionPostgres = at(PRODUCTION_ID, 'postgres');
    const stagingPostgres = at(stagingId, 'postgres');
    stagingPostgres.placement = productionPostgres.placement && {
      ...productionPostgres.placement,
      dockerNetworkIds: [],
    };
    const result = trace(graph, fromService(stagingApi, 'tcp://postgres:5432'));
    expect(result.outcome.kind).toBe('blocked');
    expect(result.hops.at(-1)?.title).toMatch(/Docker DNS can't see postgres from api/);
    expect(result.hops.at(-1)?.at).toEqual({ type: 'service', id: stagingPostgres.id });
  });

  it('shared servers make the published ports collide across environments', () => {
    const { graph } = stackWithStaging('same-servers');
    expect(publishConflicts(graph).map((c) => c.message)).toContain(
      'Bind for 0.0.0.0:443 failed: port is already allocated',
    );
  });
});

describe('suggestions and the matrix are scoped to one environment', () => {
  it('suggests only services of the source environment as internal targets', () => {
    const { graph, at, stagingId } = stackWithStaging('same-servers');
    const billing = {
      ...app('billing', [], 'billing'),
      placement: at(PRODUCTION_ID, 'api').placement,
    };
    graph.nodes.push(billing);
    const labels = (id: string) =>
      suggestTargets(graph, { kind: 'service', nodeId: id }).map((s) => s.label);
    expect(labels(at(PRODUCTION_ID, 'api').id)).toContain('billing:3000');
    expect(labels(at(stagingId, 'api').id)).not.toContain('billing:3000');
    expect(labels(at(stagingId, 'api').id)).toContain('postgres:5432');
  });

  it('variableTargets lists the connection URLs of a service as dialable targets', () => {
    const { graph, api } = productionStack();
    expect(variableTargets(graph, api)).toEqual([
      { key: 'DATABASE_URL', target: 'postgres://postgres/app' },
    ]);
  });

  it('reachabilityMatrix with an environment lists only its services', () => {
    const { graph, at, stagingId } = stackWithStaging('new-servers');
    const matrix = reachabilityMatrix(graph, stagingId);
    const ids = new Set(matrix.columns.map((c) => c.nodeId));
    expect([...ids].sort()).toEqual(
      ['caddy', 'api', 'postgres'].map((name) => at(stagingId, name).id).sort(),
    );
    expect(matrix.sources.filter((s) => s.kind === 'service')).toHaveLength(3);
    expect(reachabilityMatrix(graph).columns.length).toBeGreaterThan(matrix.columns.length);
  });
});

describe('graph type sanity', () => {
  it('stackWithStaging builds a valid two-environment graph', () => {
    const { graph } = stackWithStaging('none');
    const typed: InfraGraph = graph;
    expect(typed.environments.map((e) => e.name)).toEqual(['production', 'staging']);
  });
});
