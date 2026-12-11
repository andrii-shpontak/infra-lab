import { describe, expect, it } from 'vitest';
import { defaultCloudflareSettings } from '../model/defaults';
import { addNetwork, attachHost } from '../graph/topology';
import { createPrivateNetwork } from '../graph/factories';
import {
  allowIn,
  app,
  deploy,
  first,
  fromInternet,
  graphWithHosts,
  productionStack,
  pub,
  variable,
} from '../testing';
import {
  auditClean,
  blocked,
  cloudflareSetting,
  reachesInternet,
  servedThroughLoadBalancer,
  servedThroughTunnel,
  blockedByFirewall,
  dependencyWorks,
  findService,
  hostOf,
  publicIpOf,
  reaches,
  reachesServer,
  routedPrivately,
  servedThroughCloudflare,
  withPublicIp,
} from './checks';

function exposedHello() {
  const { graph, hosts } = graphWithHosts('hetzner');
  const host = first(hosts);
  const hello = app('hello');
  deploy(graph, hello, host, [pub(3000)]);
  host.cloudFirewall.enabled = true;
  allowIn(host, 3000);
  const ip = host.publicIp ?? '';
  return { graph, host, hello, ip };
}

describe('lookups', () => {
  it('finds services by name and environment, and their server and address', () => {
    const { graph, host, hello, ip } = exposedHello();
    expect(findService(graph, 'hello')).toBe(hello);
    expect(findService(graph, 'hello', 'production')).toBe(hello);
    expect(findService(graph, 'hello', 'staging')).toBeUndefined();
    expect(hostOf(graph, hello)).toBe(host);
    expect(publicIpOf(graph, host.name)).toBe(ip);
    expect(publicIpOf(graph, 'nope')).toBeNull();
  });

  it('withPublicIp explains a missing server', () => {
    const { graph } = exposedHello();
    const result = withPublicIp(graph, 'web-9', () => {
      throw new Error('not called');
    });
    expect(result).toEqual({
      done: false,
      detail: "web-9 doesn't exist or has no public IP.",
      trace: null,
    });
  });
});

describe('reaches', () => {
  it('is done when the trace arrives at the named service', () => {
    const { graph, ip } = exposedHello();
    const request = fromInternet(`http://${ip}:3000`);
    expect(reaches(graph, request, { service: 'hello' })).toEqual({
      done: true,
      detail: null,
      trace: request,
    });
  });

  it("names the last failing hop when it doesn't arrive", () => {
    const { graph, host, ip } = exposedHello();
    host.cloudFirewall.inbound = [];
    const result = reaches(graph, fromInternet(`http://${ip}:3000`), { service: 'hello' });
    expect(result.done).toBe(false);
    expect(result.detail).toBe(
      `Cloud Firewall on ${host.name} blocks 3000/tcp from the whole internet`,
    );
  });

  it('says what it reached instead', () => {
    const { graph, ip } = exposedHello();
    const result = reaches(graph, fromInternet(`http://${ip}:3000`), { service: 'other' });
    expect(result.detail).toBe('Reached hello instead.');
  });

  it('reports an invalid request', () => {
    const { graph } = exposedHello();
    const result = reaches(graph, fromInternet('???'), { service: 'hello' });
    expect(result.done).toBe(false);
    expect(result.detail).not.toBeNull();
  });
});

describe('reachesServer', () => {
  it('accepts SSH that lands on the named server', () => {
    const { graph, host, ip } = exposedHello();
    host.cloudFirewall.inbound = [];
    allowIn(host, 22);
    const request = {
      source: { kind: 'laptop', ip: '192.0.2.10' },
      target: `ssh root@${ip}`,
    } as const;
    expect(reachesServer(graph, request, host.name).done).toBe(true);
    expect(reachesServer(graph, request, 'other').detail).toBe(`Reached ${host.name} instead.`);
  });
});

describe('blocked', () => {
  it('is done once the request no longer arrives', () => {
    const { graph, host, ip } = exposedHello();
    const request = fromInternet(`http://${ip}:3000`);
    expect(blocked(graph, request)).toEqual({
      done: false,
      detail: 'It still reaches hello.',
      trace: request,
    });
    host.cloudFirewall.inbound = [];
    expect(blocked(graph, request).done).toBe(true);
  });
});

describe('blockedByFirewall', () => {
  it('does not accept a proxy that merely has no route', () => {
    const { graph, host, ip } = exposedHello();
    const request = fromInternet(`http://${ip}:3000`);
    host.cloudFirewall.inbound = [];
    expect(blockedByFirewall(graph, request).done).toBe(true);
    host.cloudFirewall.enabled = false;
    host.hostFirewall.enabled = false;
    const [published] = hello(graph).placement?.publish ?? [];
    if (published) published.hostPort = 3001;
    const result = blockedByFirewall(graph, request);
    expect(result.done).toBe(false);
    expect(result.detail).toContain('still open');
  });

  function hello(graph: ReturnType<typeof exposedHello>['graph']) {
    const node = findService(graph, 'hello');
    if (node === undefined) throw new Error('hello expected');
    return node;
  }
});

describe('auditClean', () => {
  it('reports the first finding of the given rules only', () => {
    const { graph, host } = productionStack();
    const postgres = findService(graph, 'postgres');
    if (postgres?.placement == null) throw new Error('postgres expected');
    postgres.placement.publish = [pub(5432)];
    const result = auditClean(graph, ['database-exposed']);
    expect(result.done).toBe(false);
    expect(result.detail).toContain(
      `postgres on ${host.name} is reachable from the whole internet`,
    );
    expect(auditClean(graph, ['port-conflict']).done).toBe(true);
    expect(auditClean(graph, ['database-exposed'], { service: 'api' }).done).toBe(true);
    expect(auditClean(graph, ['database-exposed'], { service: 'postgres' }).done).toBe(false);
  });
});

describe('dependencyWorks and routedPrivately', () => {
  it('follows the reference from api to postgres', () => {
    const { graph } = productionStack();
    expect(dependencyWorks(graph, { service: 'api' }, { service: 'postgres' }).done).toBe(true);
    expect(routedPrivately(graph, { service: 'api' }, { service: 'postgres' }).detail).toBe(
      'api reaches postgres, but not over a private network.',
    );
  });

  it('says so when the reference is gone or a service is missing', () => {
    const { graph, api } = productionStack();
    api.variables = [variable('NODE_ENV', 'production')];
    expect(dependencyWorks(graph, { service: 'api' }, { service: 'postgres' }).detail).toBe(
      "api doesn't reference postgres any more.",
    );
    expect(dependencyWorks(graph, { service: 'api' }, { service: 'redis' }).detail).toBe(
      "redis doesn't exist.",
    );
  });

  it('reports the failing hop when the connection does not arrive', () => {
    const { graph, postgres } = productionStack();
    postgres.placement = null;
    expect(dependencyWorks(graph, { service: 'api' }, { service: 'postgres' }).detail).toBe(
      "postgres isn't deployed",
    );
  });

  it('accepts a path over a private network', () => {
    const { graph, api, random } = productionStack();
    const second = first(graphWithHosts('hetzner').hosts);
    second.id = 'db-1-id';
    second.name = 'db-1';
    for (const network of second.dockerNetworks) network.id = 'db-1-default';
    second.publicIp = '198.51.100.9';
    graph.hosts.push(second);
    const first1 = first(graph.hosts);
    const network = createPrivateNetwork('vpc', 'hetzner', graph, random);
    addNetwork(graph, network);
    attachHost(graph, first1.id, network.id);
    attachHost(graph, second.id, network.id);
    const postgres = findService(graph, 'postgres');
    if (postgres === undefined) throw new Error('postgres expected');
    postgres.placement = {
      hostId: second.id,
      dockerNetworkIds: [first(second.dockerNetworks).id],
      publish: [pub(5432, 5432, first(second.interfaces).ip)],
      kubernetes: null,
    };
    const url = api.variables.find((candidate) => candidate.key === 'DATABASE_URL');
    if (url === undefined) throw new Error('DATABASE_URL expected');
    url.value = `postgresql://\${{postgres.POSTGRES_USER}}:\${{postgres.POSTGRES_PASSWORD}}@${first(second.interfaces).ip}:5432/\${{postgres.POSTGRES_DB}}`;
    expect(routedPrivately(graph, { service: 'api' }, { service: 'postgres' }).done).toBe(true);
  });
});

describe('servedThroughCloudflare', () => {
  it('needs a proxied record, not just a reachable service', () => {
    const { graph, host } = productionStack();
    host.cloudFirewall.enabled = true;
    allowIn(host, 443);
    allowIn(host, 80);
    graph.dnsZones.push({
      id: 'zone',
      domain: 'example.com',
      provider: 'cloudflare',
      cloudflare: defaultCloudflareSettings(),
      records: [
        { id: 'r', name: 'api', type: 'A', value: host.publicIp ?? '', ttl: 1, proxied: false },
      ],
    });
    const request = fromInternet('https://api.example.com');
    expect(reaches(graph, request, { service: 'api' }).done).toBe(true);
    expect(servedThroughCloudflare(graph, request, { service: 'api' }).detail).toBe(
      "The request goes straight to the server, not through Cloudflare's proxy.",
    );
    const [zone] = graph.dnsZones;
    const record = zone?.records[0];
    if (record === undefined) throw new Error('record expected');
    record.proxied = true;
    expect(servedThroughCloudflare(graph, request, { service: 'api' }).done).toBe(true);
  });
});

describe('cloudflareSetting', () => {
  it('reports the problem of the zone, and a missing zone', () => {
    const { graph } = productionStack();
    expect(cloudflareSetting(graph, 'example.com', () => null).detail).toBe(
      'example.com is not a Cloudflare zone.',
    );
    graph.dnsZones.push({
      id: 'zone',
      domain: 'example.com',
      provider: 'cloudflare',
      cloudflare: defaultCloudflareSettings(),
      records: [],
    });
    const strict = (settings: { sslMode: string }): string | null =>
      settings.sslMode === 'strict' ? null : 'not strict';
    expect(cloudflareSetting(graph, 'example.com', strict).detail).toBe('not strict');
    const [zone] = graph.dnsZones;
    if (zone?.cloudflare === null || zone === undefined) throw new Error('zone expected');
    zone.cloudflare.sslMode = 'strict';
    expect(cloudflareSetting(graph, 'example.com', strict).done).toBe(true);
  });
});

describe('served through a tunnel or a load balancer', () => {
  it('name the missing hop when the request goes straight to the server', () => {
    const { graph, ip } = exposedHello();
    const request = fromInternet(`http://${ip}:3000`);
    expect(reaches(graph, request, { service: 'hello' }).done).toBe(true);
    expect(servedThroughTunnel(graph, request, { service: 'hello' }).detail).toBe(
      'The request does not use a Cloudflare Tunnel.',
    );
    expect(servedThroughLoadBalancer(graph, request, { service: 'hello' }).detail).toBe(
      'The request does not go through a load balancer.',
    );
  });
});

describe('reachesInternet', () => {
  it('needs the service and an outgoing way', () => {
    const { graph } = productionStack();
    expect(reachesInternet(graph, { service: 'nope' }, 'https://api.stripe.com').detail).toBe(
      "nope doesn't exist.",
    );
    expect(reachesInternet(graph, { service: 'api' }, 'https://api.stripe.com').done).toBe(true);
  });
});
