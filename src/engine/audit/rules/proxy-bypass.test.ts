import { describe, expect, it } from 'vitest';
import { app, deploy, findingsOf, first, graphWithHosts, proxy, pub } from '../../testing';
import { proxyBypass } from './proxy-bypass';

describe('proxy-bypass', () => {
  it('flags a service that is behind a proxy and also published directly', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    const api = app('api');
    deploy(graph, proxy('caddy', [{ target: api }]), first(hosts), [pub(80)]);
    deploy(graph, api, first(hosts), [pub(3000)]);
    expect(findingsOf(proxyBypass, graph).map((f) => f.message)).toEqual([
      'api is behind caddy, but 203.0.113.2:3000 also exposes it directly, skipping TLS and whatever caddy enforces.',
    ]);
  });

  it('stays quiet when only the proxy is published', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    const api = app('api');
    deploy(graph, proxy('caddy', [{ target: api }]), first(hosts), [pub(80)]);
    deploy(graph, api, first(hosts));
    expect(findingsOf(proxyBypass, graph)).toEqual([]);
  });

  it('does not complain about services that no proxy routes to', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    deploy(graph, app('api'), first(hosts), [pub(3000)]);
    expect(findingsOf(proxyBypass, graph)).toEqual([]);
  });
});
