import { describe, expect, it } from 'vitest';
import { app, deploy, findingsOf, first, graphWithHosts, proxy, pub } from '../../testing';
import { activeWithoutHealthcheck } from './active-without-healthcheck';

function setup(healthChecks: 'none' | 'passive' | 'active', withHealthcheck: boolean) {
  const { graph, hosts } = graphWithHosts('hetzner');
  const api = app('api');
  if (withHealthcheck) api.healthcheck = { path: '/health', intervalSec: 10 };
  const edge = proxy('edge', [{ host: 'example.com', target: api }]);
  edge.loadBalancing.healthChecks = healthChecks;
  deploy(graph, edge, first(hosts), [pub(80)]);
  deploy(graph, api, first(hosts));
  return graph;
}

describe('active-without-healthcheck', () => {
  it('flags active checks against a service without a healthcheck', () => {
    expect(findingsOf(activeWithoutHealthcheck, setup('active', false))).toMatchObject([
      {
        severity: 'warning',
        message: 'edge runs active health checks, but api has no healthcheck path to probe.',
      },
    ]);
  });

  it('stays quiet when the target has a healthcheck or the checks are not active', () => {
    expect(findingsOf(activeWithoutHealthcheck, setup('active', true))).toEqual([]);
    expect(findingsOf(activeWithoutHealthcheck, setup('passive', false))).toEqual([]);
    expect(findingsOf(activeWithoutHealthcheck, setup('none', false))).toEqual([]);
  });
});
