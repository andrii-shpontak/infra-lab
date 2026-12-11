import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../counterRandom';
import type { InfraGraph, InfraNode, ProxyNode } from '../model/types';
import { PRODUCTION_ID, app, graphOf, variable } from '../testing';
import { deriveEdges } from './edges';
import { createNode } from './factories';
import { addNode, connect, disconnect, duplicateNode, removeNode, renameNode } from './operations';

function build(...specs: Parameters<typeof createNode>[0][]): {
  graph: InfraGraph;
  nodes: InfraNode[];
  random: ReturnType<typeof createCounterRandom>;
} {
  const random = createCounterRandom();
  const graph = graphOf();
  const nodes = specs.map((spec) => {
    const node = createNode(spec, graph, random, PRODUCTION_ID);
    addNode(graph, node);
    return node;
  });
  return { graph, nodes, random };
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error('index out of range');
  return item;
}

function proxyOf(node: InfraNode): ProxyNode {
  if (node.kind !== 'proxy') throw new Error('proxy expected');
  return node;
}

describe('addNode / removeNode', () => {
  it('adds a node', () => {
    const { graph } = build({ kind: 'app' });
    expect(graph.nodes).toHaveLength(1);
  });
  it('removes the node and routes pointing at it but keeps variable references', () => {
    const { graph, nodes, random } = build(
      { kind: 'proxy', engine: 'caddy' },
      { kind: 'app' },
      { kind: 'database', engine: 'postgres' },
    );
    const [caddy, api, pg] = [at(nodes, 0), at(nodes, 1), at(nodes, 2)];
    connect(graph, caddy.id, api.id, random);
    connect(graph, api.id, pg.id, random);
    removeNode(graph, api.id);
    expect(graph.nodes.map((n) => n.id)).toEqual([caddy.id, pg.id]);
    expect(proxyOf(caddy).routes).toEqual([]);

    removeNode(graph, pg.id);
    removeNode(graph, 'unknown');
    expect(graph.nodes.map((n) => n.id)).toEqual([caddy.id]);
  });
  it('leaves references in other nodes untouched', () => {
    const { graph, nodes, random } = build(
      { kind: 'app' },
      { kind: 'database', engine: 'postgres' },
    );
    connect(graph, at(nodes, 0).id, at(nodes, 1).id, random);
    removeNode(graph, at(nodes, 1).id);
    expect(at(graph.nodes, 0).variables.some((v) => v.value === '${{postgres.DATABASE_URL}}')).toBe(
      true,
    );
  });
});

describe('renameNode', () => {
  it('renames and rewrites references, including spaced ones', () => {
    const graph = graphOf(
      app('api', [
        variable('A', '${{postgres.DATABASE_URL}}'),
        variable('B', '${{ postgres.PORT }}/${{postgres.HOST}}'),
        variable('C', '${{other.X}} ${{PORT}}'),
      ]),
      app('postgres', [variable('SELF', '${{postgres.PORT}}')]),
      app('other'),
    );
    const result = renameNode(graph, 'postgres', 'db');
    expect(result).toEqual({
      ok: true,
      message: 'Renamed postgres to db; updated 4 variable references.',
    });
    const [api, db] = graph.nodes;
    expect(api?.variables.map((v) => v.value)).toEqual([
      '${{db.DATABASE_URL}}',
      '${{db.PORT}}/${{db.HOST}}',
      '${{other.X}} ${{PORT}}',
    ]);
    expect(db?.name).toBe('db');
    expect(db?.variables[0]?.value).toBe('${{db.PORT}}');
  });
  it('does not touch prefix-like names', () => {
    const graph = graphOf(app('api', [variable('A', '${{pg-2.X}}')]), app('pg'), app('pg-2'));
    renameNode(graph, 'pg', 'db');
    expect(at(graph.nodes, 0).variables[0]?.value).toBe('${{pg-2.X}}');
  });
  it('rejects invalid and duplicate names, leaving the graph unchanged', () => {
    const graph = graphOf(app('api'), app('db'));
    const before = structuredClone(graph);
    expect(renameNode(graph, 'api', 'Bad Name').ok).toBe(false);
    expect(renameNode(graph, 'api', 'db')).toMatchObject({ ok: false });
    expect(renameNode(graph, 'missing', 'x')).toMatchObject({ ok: false });
    expect(graph).toEqual(before);
  });
  it('treats renaming to the same name as a no-op success', () => {
    const graph = graphOf(app('api'));
    expect(renameNode(graph, 'api', 'api').ok).toBe(true);
  });
});

describe('connect', () => {
  it('rejects self connection', () => {
    const { graph, nodes, random } = build({ kind: 'app' });
    expect(connect(graph, at(nodes, 0).id, at(nodes, 0).id, random).ok).toBe(false);
  });
  it('rejects a database as source', () => {
    const { graph, nodes, random } = build(
      { kind: 'database', engine: 'postgres' },
      { kind: 'app' },
    );
    expect(connect(graph, at(nodes, 0).id, at(nodes, 1).id, random)).toEqual({
      ok: false,
      reason:
        "Databases don't open connections to other services. Connect from the app to the database instead.",
    });
  });
  it('rejects a target without listen ports', () => {
    const { graph, nodes, random } = build({ kind: 'app' }, { kind: 'app' });
    at(nodes, 1).listen = [];
    expect(connect(graph, at(nodes, 0).id, at(nodes, 1).id, random)).toEqual({
      ok: false,
      reason: "app-2 doesn't listen on any port, so nothing can connect to it.",
    });
  });
  it('rejects unknown nodes', () => {
    const { graph, nodes, random } = build({ kind: 'app' });
    expect(connect(graph, at(nodes, 0).id, 'nope', random).ok).toBe(false);
  });
  it('adds a connection variable for app -> database', () => {
    const { graph, nodes, random } = build({ kind: 'app' }, { kind: 'database', engine: 'redis' });
    const result = connect(graph, at(nodes, 0).id, at(nodes, 1).id, random);
    expect(result.ok).toBe(true);
    expect(at(nodes, 0).variables.at(-1)).toEqual({
      key: 'REDIS_URL',
      value: '${{redis.REDIS_URL}}',
      secret: false,
    });
    expect(deriveEdges(graph)).toHaveLength(1);
  });
  it('prefixes the key when the connection variable is taken', () => {
    const { graph, nodes, random } = build(
      { kind: 'app' },
      { kind: 'database', engine: 'postgres' },
      { kind: 'database', engine: 'postgres' },
    );
    connect(graph, at(nodes, 0).id, at(nodes, 1).id, random);
    connect(graph, at(nodes, 0).id, at(nodes, 2).id, random);
    expect(at(nodes, 0).variables.slice(-2)).toEqual([
      { key: 'DATABASE_URL', value: '${{postgres.DATABASE_URL}}', secret: false },
      { key: 'POSTGRES_2_DATABASE_URL', value: '${{postgres-2.DATABASE_URL}}', secret: false },
    ]);
  });
  it('adds an URL variable for app -> app', () => {
    const { graph, nodes, random } = build({ kind: 'app' }, { kind: 'app' });
    const result = connect(graph, at(nodes, 0).id, at(nodes, 1).id, random);
    expect(result.ok).toBe(true);
    expect(at(nodes, 0).variables.at(-1)).toEqual({
      key: 'APP_2_URL',
      value: 'http://${{app-2.HOST}}:${{app-2.PORT}}',
      secret: false,
    });
  });
  it('adds an URL variable for app -> proxy', () => {
    const { graph, nodes, random } = build({ kind: 'app' }, { kind: 'proxy', engine: 'caddy' });
    connect(graph, at(nodes, 0).id, at(nodes, 1).id, random);
    expect(at(nodes, 0).variables.at(-1)?.key).toBe('CADDY_URL');
  });
  it('rejects a repeated reference connection', () => {
    const { graph, nodes, random } = build(
      { kind: 'app' },
      { kind: 'database', engine: 'postgres' },
    );
    connect(graph, at(nodes, 0).id, at(nodes, 1).id, random);
    expect(connect(graph, at(nodes, 0).id, at(nodes, 1).id, random)).toMatchObject({ ok: false });
    expect(at(nodes, 0).variables).toHaveLength(2);
  });
  it('adds a route for proxy -> app, falling back to /<name> when / is taken', () => {
    const { graph, nodes, random } = build(
      { kind: 'proxy', engine: 'caddy' },
      { kind: 'app' },
      { kind: 'app' },
    );
    const caddy = proxyOf(at(nodes, 0));
    expect(connect(graph, caddy.id, at(nodes, 1).id, random)).toEqual({
      ok: true,
      message: 'caddy now routes / to app:3000',
    });
    expect(connect(graph, caddy.id, at(nodes, 2).id, random)).toEqual({
      ok: true,
      message: 'caddy now routes /app-2 to app-2:3000',
    });
    expect(caddy.routes.map((r) => [r.host, r.pathPrefix, r.targetId, r.targetPort])).toEqual([
      ['', '/', at(nodes, 1).id, 3000],
      ['', '/app-2', at(nodes, 2).id, 3000],
    ]);
    expect(connect(graph, caddy.id, at(nodes, 2).id, random)).toMatchObject({ ok: false });
    expect(caddy.routes).toHaveLength(2);
  });
  it('routes proxy -> database using the first listen port', () => {
    const { graph, nodes, random } = build(
      { kind: 'proxy', engine: 'nginx' },
      { kind: 'database', engine: 'postgres' },
    );
    connect(graph, at(nodes, 0).id, at(nodes, 1).id, random);
    expect(proxyOf(at(nodes, 0)).routes[0]?.targetPort).toBe(5432);
  });
  it('allows app -> proxy even when a route in the other direction exists', () => {
    const { graph, nodes, random } = build({ kind: 'proxy', engine: 'caddy' }, { kind: 'app' });
    connect(graph, at(nodes, 0).id, at(nodes, 1).id, random);
    expect(connect(graph, at(nodes, 1).id, at(nodes, 0).id, random).ok).toBe(true);
  });
});

describe('disconnect', () => {
  it('removes every referencing variable', () => {
    const graph = graphOf(
      app('api', [
        variable('A', '${{db.URL}}'),
        variable('B', 'x ${{ db.PORT }}'),
        variable('C', '${{other.X}}'),
      ]),
      app('db'),
      app('other'),
    );
    const edge = deriveEdges(graph).find((e) => e.targetId === 'db');
    if (!edge) throw new Error('edge expected');
    expect(disconnect(graph, edge)).toEqual({ ok: true, message: 'Removed A, B from api.' });
    expect(at(graph.nodes, 0).variables.map((v) => v.key)).toEqual(['C']);
    expect(deriveEdges(graph).map((e) => e.targetId)).toEqual(['other']);
  });
  it('removes every route to the target', () => {
    const { graph, nodes, random } = build(
      { kind: 'proxy', engine: 'caddy' },
      { kind: 'app' },
      { kind: 'app' },
    );
    const caddy = proxyOf(at(nodes, 0));
    connect(graph, caddy.id, at(nodes, 1).id, random);
    connect(graph, caddy.id, at(nodes, 2).id, random);
    caddy.routes.push({
      id: 'extra',
      host: 'x.dev',
      pathPrefix: '/',
      targetId: at(nodes, 1).id,
      targetPort: 3000,
    });
    const edge = deriveEdges(graph).find((e) => e.targetId === at(nodes, 1).id);
    if (!edge) throw new Error('edge expected');
    expect(disconnect(graph, edge)).toEqual({
      ok: true,
      message: 'Removed 2 routes from caddy to app.',
    });
    expect(caddy.routes.map((r) => r.targetId)).toEqual([at(nodes, 2).id]);
  });
  it('fails when there is nothing to remove or nodes are gone', () => {
    const graph = graphOf(app('api'), app('db'));
    const base = { id: 'x', sourceId: 'api', targetId: 'db', labels: [] };
    expect(disconnect(graph, { ...base, kind: 'reference' })).toMatchObject({ ok: false });
    expect(disconnect(graph, { ...base, kind: 'route' })).toMatchObject({ ok: false });
    expect(disconnect(graph, { ...base, kind: 'reference', targetId: 'gone' })).toMatchObject({
      ok: false,
    });
  });
});

describe('duplicateNode', () => {
  it('copies the service under <name>-2, unplaced, with new ids and the same variables', () => {
    const api = app('api', [variable('PORT', '3000'), variable('URL', '${{db.URL}}')]);
    api.placement = {
      hostId: 'host-1',
      dockerNetworkIds: ['net-1'],
      publish: [],
      kubernetes: null,
    };
    api.replicas = 3;
    const graph = graphOf(api);
    const random = createCounterRandom();
    const id = duplicateNode(graph, api.id, random);
    const copy = graph.nodes.find((node) => node.id === id);
    expect(graph.nodes).toHaveLength(2);
    expect(id).not.toBe(api.id);
    expect(copy).toMatchObject({
      name: 'api-2',
      environmentId: PRODUCTION_ID,
      replicas: 3,
      placement: null,
      variables: api.variables,
    });
    expect(api.placement).not.toBeNull();
  });

  it('picks the first free name and keeps names of other environments out of the way', () => {
    const api = app('api');
    const graph = graphOf(api, app('api-2'), app('api-3', [], 'x', 'other'));
    const id = duplicateNode(graph, api.id, createCounterRandom());
    expect(graph.nodes.find((node) => node.id === id)?.name).toBe('api-3');
  });

  it('gives a duplicated proxy fresh route ids', () => {
    const random = createCounterRandom();
    const gateway = createNode(
      { kind: 'proxy', engine: 'caddy' },
      graphOf(),
      random,
      PRODUCTION_ID,
    );
    if (gateway.kind !== 'proxy') throw new Error('proxy expected');
    gateway.routes = [{ id: 'r1', host: '', pathPrefix: '/', targetId: 'api', targetPort: 3000 }];
    const graph = graphOf(gateway);
    const id = duplicateNode(graph, gateway.id, random);
    const copy = graph.nodes.find((node) => node.id === id);
    expect(copy?.kind === 'proxy' && copy.routes[0]?.id).not.toBe('r1');
    expect(gateway.routes[0]?.id).toBe('r1');
  });

  it('throws for a service that does not exist', () => {
    expect(() => duplicateNode(graphOf(), 'nope', createCounterRandom())).toThrow();
  });
});

describe('network policies follow the services they name', () => {
  function withPolicy(): { graph: InfraGraph; apiId: string } {
    const graph = graphOf();
    const api = app('api');
    graph.nodes.push(api, app('postgres'));
    graph.networkPolicies.push({
      id: 'p1',
      environmentId: PRODUCTION_ID,
      serviceName: 'postgres',
      ingress: [{ id: 'r1', fromServices: ['api', 'worker'], fromIngress: false, ports: [5432] }],
    });
    return { graph, apiId: api.id };
  }

  it('rewrites the selected and the allowed names on rename', () => {
    const { graph, apiId } = withPolicy();
    expect(renameNode(graph, apiId, 'backend').ok).toBe(true);
    expect(graph.networkPolicies[0]?.ingress[0]?.fromServices).toEqual(['backend', 'worker']);
    const postgres = graph.nodes.find((node) => node.name === 'postgres');
    expect(renameNode(graph, postgres?.id ?? '', 'db').ok).toBe(true);
    expect(graph.networkPolicies[0]?.serviceName).toBe('db');
  });

  it('drops the policy of a removed service and its name from other rules', () => {
    const { graph, apiId } = withPolicy();
    removeNode(graph, apiId);
    expect(graph.networkPolicies[0]?.ingress[0]?.fromServices).toEqual(['worker']);
    const postgres = graph.nodes.find((node) => node.name === 'postgres');
    removeNode(graph, postgres?.id ?? '');
    expect(graph.networkPolicies).toEqual([]);
  });
});
