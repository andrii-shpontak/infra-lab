import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../counterRandom';
import { PRODUCTION_ID, app, graphOf, variable } from '../testing';
import { deriveEdges } from './edges';
import { createNode } from './factories';

describe('deriveEdges', () => {
  it('derives one reference edge per pair with unique labels', () => {
    const graph = graphOf(
      app('api', [
        variable('DB', '${{db.URL}}'),
        variable('DB2', '${{db.URL}} ${{db.OTHER}}'),
        variable('SELF', '${{SELF2}}'),
      ]),
      app('db'),
    );
    expect(deriveEdges(graph)).toEqual([
      {
        id: 'reference:api->db',
        sourceId: 'api',
        targetId: 'db',
        kind: 'reference',
        labels: ['DB', 'DB2'],
      },
    ]);
  });
  it('ignores self references and missing nodes', () => {
    const graph = graphOf(
      app('api', [
        variable('A', '${{api.PORT}}'),
        variable('B', '${{ghost.X}}'),
        variable('C', '${{PORT}}'),
      ]),
    );
    expect(deriveEdges(graph)).toEqual([]);
  });
  it('derives route edges with host/path labels', () => {
    const caddy = createNode(
      { kind: 'proxy', engine: 'caddy' },
      graphOf(),
      createCounterRandom(),
      PRODUCTION_ID,
    );
    if (caddy.kind !== 'proxy') throw new Error('proxy expected');
    caddy.routes = [
      { id: 'r1', host: '', pathPrefix: '/', targetId: 'api', targetPort: 3000 },
      { id: 'r2', host: 'example.com', pathPrefix: '/api', targetId: 'api', targetPort: 3000 },
      { id: 'r3', host: '', pathPrefix: '/x', targetId: 'ghost', targetPort: 1 },
      { id: 'r4', host: '', pathPrefix: '/self', targetId: caddy.id, targetPort: 80 },
    ];
    const edges = deriveEdges(graphOf(caddy, app('api')));
    expect(edges).toEqual([
      {
        id: `route:${caddy.id}->api`,
        sourceId: caddy.id,
        targetId: 'api',
        kind: 'route',
        labels: ['*/', 'example.com/api'],
      },
    ]);
  });
  it('keeps reference and route edges separate for the same pair', () => {
    const caddy = createNode(
      { kind: 'proxy', engine: 'caddy' },
      graphOf(),
      createCounterRandom(),
      PRODUCTION_ID,
    );
    if (caddy.kind !== 'proxy') throw new Error('proxy expected');
    caddy.variables = [variable('U', '${{api.HOST}}')];
    caddy.routes = [{ id: 'r', host: '', pathPrefix: '/', targetId: 'api', targetPort: 3000 }];
    expect(deriveEdges(graphOf(caddy, app('api'))).map((e) => e.kind)).toEqual([
      'reference',
      'route',
    ]);
  });
});
