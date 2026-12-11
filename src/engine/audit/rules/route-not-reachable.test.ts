import { describe, expect, it } from 'vitest';
import type { InfraGraph } from '../../model/types';
import {
  PRODUCTION_ID,
  allowIn,
  findingsOf,
  fromInternet,
  productionAndStaging,
  productionStack,
} from '../../testing';
import { routeNotReachable } from './route-not-reachable';

function zoneWith(graph: InfraGraph, records: [string, string][]): void {
  graph.dnsZones.push({
    id: 'zone',
    domain: 'example.com',
    provider: 'route53',
    cloudflare: null,
    records: records.map(([name, value]) => ({
      id: `r-${name}`,
      name,
      type: 'A',
      value,
      ttl: 300,
      proxied: false,
    })),
  });
}

describe('route-not-reachable', () => {
  it('is quiet when the host resolves to the proxy and the proxy reaches the target', () => {
    const { graph, host } = productionStack();
    zoneWith(graph, [['api', host.publicIp ?? '']]);
    allowIn(host, 80);
    allowIn(host, 443);
    expect(findingsOf(routeNotReachable, graph)).toEqual([]);
  });

  it('skips routes without a host or with a wildcard, and undeployed proxies', () => {
    const { graph, caddy } = productionStack();
    const route = caddy.routes[0];
    if (route === undefined) throw new Error('route expected');
    caddy.routes = [
      { ...route, id: 'a', host: '' },
      { ...route, id: 'b', host: '*.example.com' },
    ];
    expect(findingsOf(routeNotReachable, graph)).toEqual([]);
    caddy.routes = [route];
    caddy.placement = null;
    expect(findingsOf(routeNotReachable, graph)).toEqual([]);
  });

  it('explains where the request stops when the name does not resolve', () => {
    const { graph, caddy, api } = productionStack();
    const finding = findingsOf(routeNotReachable, graph)[0];
    expect(finding).toEqual({
      ruleId: 'route-not-reachable',
      severity: 'warning',
      message: "api.example.com doesn't reach api: api.example.com doesn't resolve.",
      fix: 'Point a DNS record for api.example.com at the server running caddy, and check the trace.',
      docsUrl: routeNotReachable.docsUrl,
      at: [
        { type: 'service', id: caddy.id },
        { type: 'service', id: api.id },
      ],
      trace: fromInternet('https://api.example.com/'),
    });
  });

  it('says which service a host leads to when the traffic lands in another environment', () => {
    const { graph, at, stagingId, host } = productionAndStaging('new-servers');
    const stagingCaddy = at(stagingId, 'caddy');
    if (stagingCaddy.kind !== 'proxy') throw new Error('proxy expected');
    const stagingRoute = stagingCaddy.routes[0];
    if (stagingRoute === undefined) throw new Error('route expected');
    stagingCaddy.routes = [{ ...stagingRoute, host: 'api.example.com' }];
    zoneWith(graph, [['api', host.publicIp ?? '']]);
    allowIn(host, 80);
    allowIn(host, 443);
    const stagingHost = graph.hosts.find((h) => h.id === stagingCaddy.placement?.hostId);
    if (stagingHost === undefined) throw new Error('host expected');
    allowIn(stagingHost, 80);
    allowIn(stagingHost, 443);

    const findings = findingsOf(routeNotReachable, graph);
    expect(findings.map((f) => f.message)).toEqual([
      'api.example.com leads to production/api, not staging/api.',
    ]);
    expect(findings[0]?.at).toEqual([
      { type: 'service', id: stagingCaddy.id },
      { type: 'service', id: at(stagingId, 'api').id },
    ]);
    expect(at(PRODUCTION_ID, 'api')).toBeDefined();
  });

  it('is quiet once the staging host points at the staging server', () => {
    const { graph, at, stagingId, host } = productionAndStaging('new-servers');
    const stagingCaddy = at(stagingId, 'caddy');
    if (stagingCaddy.kind !== 'proxy') throw new Error('proxy expected');
    const stagingRoute = stagingCaddy.routes[0];
    if (stagingRoute === undefined) throw new Error('route expected');
    stagingCaddy.routes = [{ ...stagingRoute, host: 'api.stage.example.com' }];
    const stagingHost = graph.hosts.find((h) => h.id === stagingCaddy.placement?.hostId);
    if (stagingHost === undefined) throw new Error('host expected');
    zoneWith(graph, [
      ['api', host.publicIp ?? ''],
      ['api.stage', stagingHost.publicIp ?? ''],
    ]);
    for (const h of [host, stagingHost]) {
      allowIn(h, 80);
      allowIn(h, 443);
    }
    expect(findingsOf(routeNotReachable, graph)).toEqual([]);
  });

  it('falls back to http when https does not reach the target', () => {
    const { graph, host } = productionStack();
    zoneWith(graph, [['api', host.publicIp ?? '']]);
    allowIn(host, 80);
    expect(findingsOf(routeNotReachable, graph)).toHaveLength(0);
  });
});
