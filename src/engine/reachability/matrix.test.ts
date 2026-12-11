import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../counterRandom';
import { PROJECT_TEMPLATES } from '../../content/templates';
import type { InfraGraph } from '../model/types';
import { app, database, deploy, first, graphWithHosts, pub } from '../testing';
import { reachabilityMatrix } from './matrix';
import type { MatrixAccess } from './types';

function multiCloud(): InfraGraph {
  const template = PROJECT_TEMPLATES.find((t) => t.id === 'multi-cloud');
  if (!template) throw new Error('template expected');
  return template.build(createCounterRandom(), new Date('2026-01-01T00:00:00.000Z')).graph;
}

function accessOf(
  graph: InfraGraph,
  from: string,
  to: string,
  port: number,
): MatrixAccess | null | 'self' {
  const matrix = reachabilityMatrix(graph);
  const row = matrix.sources.findIndex((s) =>
    from === 'internet' ? s.kind === 'internet' : s.kind === 'service' && s.nodeId === from,
  );
  const column = matrix.columns.findIndex((c) => c.nodeId === to && c.port === port);
  const cell = matrix.cells[row]?.[column];
  if (cell === undefined) throw new Error('cell missing');
  return cell === null ? 'self' : cell.access;
}

describe('reachabilityMatrix: multi-cloud template', () => {
  const graph = multiCloud();

  it('lists the internet and every placed service as rows, services × ports as columns', () => {
    const matrix = reachabilityMatrix(graph);
    expect(matrix.sources.map((s) => (s.kind === 'service' ? s.nodeId : s.kind))).toEqual([
      'internet',
      ...graph.nodes.map((n) => n.id),
    ]);
    expect(matrix.columns.map((c) => c.port)).toEqual([80, 443, 3000, 5432]);
  });

  it('internet reaches caddy publicly and api only through the proxy', () => {
    const caddy = graph.nodes.find((n) => n.name === 'caddy')?.id ?? '';
    const api = graph.nodes.find((n) => n.name === 'api')?.id ?? '';
    const postgres = graph.nodes.find((n) => n.name === 'postgres')?.id ?? '';
    expect(accessOf(graph, 'internet', caddy, 443)).toBe('public');
    expect(accessOf(graph, 'internet', api, 3000)).toBe('via-proxy');
    expect(accessOf(graph, 'internet', postgres, 5432)).toBeNull();
  });

  it('caddy reaches api by Docker DNS, api cannot reach postgres, own columns are null', () => {
    const [caddy, api, postgres] = ['caddy', 'api', 'postgres'].map(
      (name) => graph.nodes.find((n) => n.name === name)?.id ?? '',
    );
    expect(accessOf(graph, caddy ?? '', api ?? '', 3000)).toBe('docker-dns');
    expect(accessOf(graph, api ?? '', postgres ?? '', 5432)).toBeNull();
    expect(accessOf(graph, api ?? '', api ?? '', 3000)).toBe('self');
  });

  it('each non-empty cell carries a request that demonstrates it', () => {
    const matrix = reachabilityMatrix(graph);
    const cell = matrix.cells[0]?.[matrix.columns.findIndex((c) => c.port === 3000)];
    expect(cell?.request?.target).toBe('https://api.example.com/');
  });
});

describe('reachabilityMatrix: other access paths', () => {
  it('reports a database published on 0.0.0.0 as public', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    deploy(graph, database('db'), first(hosts), [pub(5432)]);
    expect(accessOf(graph, 'internet', 'db', 5432)).toBe('public');
  });

  it('a 127.0.0.1 publication is not public', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    deploy(graph, database('db'), first(hosts), [pub(5432, 5432, '127.0.0.1')]);
    expect(accessOf(graph, 'internet', 'db', 5432)).toBeNull();
  });

  it('a service on another server reaches a published port over the public IP', () => {
    const { graph, hosts } = graphWithHosts('hetzner', 'hetzner');
    deploy(graph, database('db'), first(hosts), [pub(5432)]);
    deploy(graph, app('api'), hosts[1] ?? first(hosts));
    expect(accessOf(graph, 'api', 'db', 5432)).toBe('public');
  });
});
