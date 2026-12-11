import { describe, expect, it } from 'vitest';
import { app, deploy, findingsOf, first, graphWithHosts, proxy, pub } from '../../testing';
import { noHealthChecksInPool } from './no-health-checks-in-pool';

function setup(healthChecks: 'none' | 'passive' | 'active') {
  const { graph, hosts } = graphWithHosts('hetzner');
  const api = app('api');
  const api2 = app('api-2');
  const edge = proxy('edge', [
    { host: 'example.com', target: api },
    { host: 'example.com', target: api2 },
  ]);
  edge.loadBalancing.healthChecks = healthChecks;
  deploy(graph, edge, first(hosts), [pub(80)]);
  deploy(graph, api, first(hosts));
  deploy(graph, api2, first(hosts));
  return { graph, api, edge };
}

describe('no-health-checks-in-pool', () => {
  it('flags a pool behind a proxy without health checks', () => {
    const { graph } = setup('none');
    expect(findingsOf(noHealthChecksInPool, graph)).toMatchObject([
      {
        severity: 'warning',
        message:
          'caddy keeps sending requests to a dead member of the pool api, api-2: it has no health checks.',
      },
    ]);
  });

  it('flags a single replicated service', () => {
    const { graph, api, edge } = setup('none');
    edge.routes = edge.routes.slice(0, 1);
    api.replicas = 3;
    expect(findingsOf(noHealthChecksInPool, graph).map((f) => f.message)).toEqual([
      'caddy keeps sending requests to a dead api replica: it has no health checks.',
    ]);
  });

  it('stays quiet with passive or active checks, or for one single-replica upstream', () => {
    expect(findingsOf(noHealthChecksInPool, setup('passive').graph)).toEqual([]);
    expect(findingsOf(noHealthChecksInPool, setup('active').graph)).toEqual([]);
    const { graph, edge } = setup('none');
    edge.routes = edge.routes.slice(0, 1);
    expect(findingsOf(noHealthChecksInPool, graph)).toEqual([]);
  });
});
