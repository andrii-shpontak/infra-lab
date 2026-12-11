import { describe, expect, it } from 'vitest';
import { createDnsZone, createPrivateNetwork } from '../graph/factories';
import { addNetwork, attachHost } from '../graph/topology';
import type { Host, InfraGraph } from '../model/types';
import {
  allowIn,
  app,
  database,
  deploy,
  first,
  fromInternet,
  fromService,
  graphWithHosts,
  proxy,
  pub,
} from '../testing';
import { trace } from './trace';
import type { TraceResult } from './types';

function world(...providers: ('hetzner' | 'aws' | 'digitalocean' | 'home')[]): {
  graph: InfraGraph;
  hosts: Host[];
} {
  const { graph, hosts } = graphWithHosts(
    ...(providers.length === 0 ? ['hetzner' as const] : providers),
  );
  return { graph, hosts };
}

const second = (hosts: Host[]): Host => {
  const host = hosts[1];
  if (host === undefined) throw new Error('second host expected');
  return host;
};

function lastHop(result: TraceResult): {
  layer: string;
  status: string;
  title: string;
  detail: string;
} {
  const hop = result.hops.at(-1);
  if (hop === undefined) throw new Error('no hops');
  return hop;
}

function blockedWith(result: TraceResult): { layer: string; symptom: string } {
  if (result.outcome.kind !== 'blocked')
    throw new Error(`expected blocked, got ${result.outcome.kind}`);
  return { layer: lastHop(result).layer, symptom: result.outcome.symptom };
}

function addZone(graph: InfraGraph, records: [string, 'A' | 'CNAME', string, boolean?][]): string {
  const zone = createDnsZone('cloudflare', graph, {
    id: () => `zone-${String(graph.dnsZones.length)}`,
    secret: () => 's',
  });
  for (const [name, type, value, proxied] of records) {
    zone.records.push({
      id: `${name}-${type}`,
      name,
      type,
      value,
      ttl: 300,
      proxied: proxied ?? false,
    });
  }
  graph.dnsZones.push(zone);
  return zone.domain;
}

describe('trace: invalid requests and the client', () => {
  it('rejects a target that does not parse', () => {
    const { graph } = world();
    const result = trace(graph, fromInternet('ftp://x.com'));
    expect(result.outcome).toEqual({
      kind: 'invalid',
      reason:
        'Unknown scheme "ftp". Supported: http, https, ssh, tcp, postgres, mysql, redis, mongodb.',
    });
    expect(result.hops).toEqual([]);
    expect(result.target).toBeNull();
  });

  it('rejects an invalid laptop IP and an unknown source service', () => {
    const { graph } = world();
    expect(
      trace(graph, { source: { kind: 'laptop', ip: '999.1.1.1' }, target: 'http://1.2.3.4' })
        .outcome.kind,
    ).toBe('invalid');
    expect(
      trace(graph, { source: { kind: 'service', nodeId: 'ghost' }, target: 'http://1.2.3.4' })
        .outcome.kind,
    ).toBe('invalid');
  });

  it('blocks a source service that is not deployed', () => {
    const { graph } = world();
    const web = app('web');
    graph.nodes.push(web);
    const result = trace(graph, fromService(web, 'http://api:3000'));
    expect(result.outcome).toEqual({
      kind: 'blocked',
      symptom: "Nothing runs: web isn't deployed.",
    });
    expect(result.hops).toHaveLength(1);
    expect(result.hops[0]).toMatchObject({
      layer: 'client',
      status: 'fail',
      title: "web isn't deployed",
    });
  });
});

describe('trace: public path to a published port', () => {
  it('reaches a service through a Docker-published port', () => {
    const { graph, hosts } = world();
    const host = first(hosts);
    const web = app('web');
    deploy(graph, web, host, [pub(8080, 3000)]);
    const result = trace(graph, fromInternet(`http://${host.publicIp ?? ''}:8080`));
    expect(result.outcome).toEqual({ kind: 'reached', target: { type: 'service', id: 'web' } });
    expect(result.hops.map((hop) => hop.layer)).toEqual([
      'client',
      'routing',
      'cloud-firewall',
      'host-firewall',
      'docker-publish',
      'container',
    ]);
    expect(result.hops.every((hop) => hop.status === 'pass')).toBe(true);
  });

  it('a cloud firewall that denies the port drops silently: curl times out', () => {
    const { graph, hosts } = world('aws');
    const host = first(hosts);
    deploy(graph, app('web'), host, [pub(8080, 3000)]);
    const result = trace(graph, fromInternet(`http://${host.publicIp ?? ''}:8080`));
    expect(blockedWith(result)).toEqual({
      layer: 'cloud-firewall',
      symptom: `curl: (28) Failed to connect to ${host.publicIp ?? ''} port 8080: Connection timed out`,
    });
    expect(result.hops.at(-1)?.fix).toContain('8080/tcp from 0.0.0.0/0');
  });

  it('uses the ssh and nc symptom styles', () => {
    const { graph, hosts } = world('aws');
    const host = first(hosts);
    const ip = host.publicIp ?? '';
    deploy(graph, app('web'), host, [pub(8080, 3000)]);
    expect(blockedWith(trace(graph, fromInternet(`ssh://root@${ip}:2222`))).symptom).toBe(
      `ssh: connect to host ${ip} port 2222: Connection timed out`,
    );
    expect(blockedWith(trace(graph, fromInternet(`${ip}:8080`))).symptom).toBe(
      `nc: connect to ${ip} port 8080 (tcp) failed: Connection timed out`,
    );
  });

  it('an AWS security group passes traffic once a rule allows the port', () => {
    const { graph, hosts } = world('aws');
    const host = first(hosts);
    deploy(graph, app('web'), host, [pub(8080, 3000)]);
    allowIn(host, 8080);
    expect(trace(graph, fromInternet(`http://${host.publicIp ?? ''}:8080`)).outcome.kind).toBe(
      'reached',
    );
  });

  it('a rule for the laptop address lets the laptop in and keeps the internet out', () => {
    const { graph, hosts } = world('aws');
    const host = first(hosts);
    deploy(graph, app('web'), host, [pub(8080, 3000)]);
    allowIn(host, 8080, '192.0.2.10/32');
    const target = `http://${host.publicIp ?? ''}:8080`;
    expect(
      trace(graph, { source: { kind: 'laptop', ip: '192.0.2.10' }, target }).outcome.kind,
    ).toBe('reached');
    expect(blockedWith(trace(graph, fromInternet(target))).layer).toBe('cloud-firewall');
  });

  it('two adjacent rules cover a wider source range together', () => {
    const { graph, hosts } = world('aws');
    const host = first(hosts);
    deploy(graph, app('web'), host, [pub(8080, 3000)]);
    allowIn(host, 8080, '0.0.0.0/1');
    allowIn(host, 8080, '128.0.0.0/1');
    expect(trace(graph, fromInternet(`http://${host.publicIp ?? ''}:8080`)).outcome.kind).toBe(
      'reached',
    );
  });

  it('nothing published: connection refused', () => {
    const { graph, hosts } = world();
    const host = first(hosts);
    deploy(graph, app('web'), host);
    const result = trace(graph, fromInternet(`http://${host.publicIp ?? ''}:8080`));
    expect(blockedWith(result)).toEqual({
      layer: 'listener',
      symptom: `curl: (7) Failed to connect to ${host.publicIp ?? ''} port 8080: Connection refused`,
    });
    expect(lastHop(result).detail).toContain('Nothing is published');
  });

  it('a publication on 127.0.0.1 is refused from outside and says why', () => {
    const { graph, hosts } = world();
    const host = first(hosts);
    deploy(graph, app('web'), host, [pub(8080, 3000, '127.0.0.1')]);
    const result = trace(graph, fromInternet(`http://${host.publicIp ?? ''}:8080`));
    expect(blockedWith(result).layer).toBe('listener');
    expect(lastHop(result).detail).toBe(
      'web is published on 127.0.0.1:8080, which only accepts connections from hetzner itself.',
    );
  });

  it('a publication on an address the server does not own never started', () => {
    const { graph, hosts } = world();
    const host = first(hosts);
    deploy(graph, app('web'), host, [pub(8080, 3000, '10.9.9.9')]);
    const result = trace(graph, fromInternet(`http://${host.publicIp ?? ''}:8080`));
    expect(blockedWith(result).layer).toBe('listener');
    expect(lastHop(result).detail).toContain('bind: cannot assign requested address');
  });

  it('a publication on a private interface address answers there but not on the public IP', () => {
    const { graph, hosts } = world('hetzner', 'hetzner');
    const [one, two] = [first(hosts), second(hosts)];
    const vpc = createPrivateNetwork('vpc', 'hetzner', graph, {
      id: () => 'vpc',
      secret: () => 's',
    });
    addNetwork(graph, vpc);
    attachHost(graph, one.id, vpc.id);
    attachHost(graph, two.id, vpc.id);
    const privateIp = two.interfaces[0]?.ip ?? '';
    const db = database('db');
    deploy(graph, db, two, [pub(5432, 5432, privateIp)]);
    const client = app('api');
    deploy(graph, client, one);
    expect(trace(graph, fromService(client, `tcp://${privateIp}:5432`)).outcome.kind).toBe(
      'reached',
    );
    expect(blockedWith(trace(graph, fromInternet(`tcp://${two.publicIp ?? ''}:5432`))).layer).toBe(
      'listener',
    );
  });
});

describe('trace: ufw and Docker', () => {
  it('Docker-published ports bypass ufw: warn, but the request still arrives', () => {
    const { graph, hosts } = world();
    const host = first(hosts);
    host.hostFirewall.enabled = true;
    deploy(graph, app('web'), host, [pub(8080, 3000)]);
    const result = trace(graph, fromInternet(`http://${host.publicIp ?? ''}:8080`));
    expect(result.outcome.kind).toBe('reached');
    const warn = result.hops.find((hop) => hop.layer === 'host-firewall');
    expect(warn).toMatchObject({
      status: 'warn',
      title: "ufw doesn't allow 8080/tcp, but Docker does",
    });
  });

  it('ufw drops a port nobody published through Docker', () => {
    const { graph, hosts } = world();
    const host = first(hosts);
    host.hostFirewall.enabled = true;
    deploy(graph, app('web'), host);
    const result = trace(graph, fromInternet(`ssh root@${host.publicIp ?? ''}`));
    expect(blockedWith(result)).toEqual({
      layer: 'host-firewall',
      symptom: `ssh: connect to host ${host.publicIp ?? ''} port 22: Connection timed out`,
    });
    expect(lastHop(result).detail).toContain('locks you out');
  });

  it('ufw with an SSH rule lets sshd answer', () => {
    const { graph, hosts } = world();
    const host = first(hosts);
    host.hostFirewall.enabled = true;
    allowIn(host, 22, '0.0.0.0/0', 'ufw');
    const result = trace(graph, fromInternet(`ssh root@${host.publicIp ?? ''}`));
    expect(result.outcome).toEqual({ kind: 'reached', target: { type: 'host', id: host.id } });
  });

  it('http to port 22 reaches sshd with a warning', () => {
    const { graph, hosts } = world();
    const host = first(hosts);
    const result = trace(graph, fromInternet(`http://${host.publicIp ?? ''}:22`));
    expect(result.outcome.kind).toBe('reached');
    expect(lastHop(result)).toMatchObject({
      layer: 'listener',
      status: 'warn',
      title: 'sshd speaks SSH, not http',
    });
  });

  it('a Docker-published SSH port beats sshd', () => {
    const { graph, hosts } = world();
    const host = first(hosts);
    const web = app('web');
    web.listen = [{ address: '0.0.0.0', port: 22, protocol: 'tcp' }];
    deploy(graph, web, host, [pub(22)]);
    expect(trace(graph, fromInternet(`ssh root@${host.publicIp ?? ''}`)).outcome).toEqual({
      kind: 'reached',
      target: { type: 'service', id: 'web' },
    });
  });
});

describe('trace: inside the container', () => {
  const setup = (mutate: (web: ReturnType<typeof app>) => void) => {
    const { graph, hosts } = world();
    const host = first(hosts);
    const web = app('web');
    mutate(web);
    deploy(graph, web, host, [pub(8080, 3000)]);
    return { graph, target: `${host.publicIp ?? ''}:8080` };
  };

  it('publishing a port the container does not listen on resets the connection', () => {
    const { graph, target } = setup((web) => {
      web.listen = [{ address: '0.0.0.0', port: 4000, protocol: 'http' }];
    });
    const result = trace(graph, fromInternet(`http://${target}`));
    expect(blockedWith(result)).toEqual({
      layer: 'container',
      symptom: 'curl: (56) Recv failure: Connection reset by peer',
    });
    expect(lastHop(result).detail).toBe('It listens on 4000.');
  });

  it('a container that listens on no port at all says so', () => {
    const { graph, target } = setup((web) => {
      web.listen = [];
    });
    expect(lastHop(trace(graph, fromInternet(`http://${target}`))).detail).toBe(
      'It listens on no port at all.',
    );
  });

  it('listening on 127.0.0.1 fails even though the port is published', () => {
    const { graph, target } = setup((web) => {
      web.listen = [{ address: '127.0.0.1', port: 3000, protocol: 'http' }];
    });
    const result = trace(graph, fromInternet(`http://${target}`));
    expect(blockedWith(result).layer).toBe('container');
    expect(lastHop(result).title).toBe('web listens on 127.0.0.1:3000');
  });

  it('listening on :: still accepts IPv4 and says so', () => {
    const { graph, target } = setup((web) => {
      web.listen = [{ address: '::', port: 3000, protocol: 'http' }];
    });
    const result = trace(graph, fromInternet(`http://${target}`));
    expect(result.outcome.kind).toBe('reached');
    expect(lastHop(result).detail).toContain('dual-stack');
  });

  it('https to an app that serves plain HTTP is a TLS error', () => {
    const { graph, target } = setup(() => undefined);
    expect(blockedWith(trace(graph, fromInternet(`https://${target}`)))).toEqual({
      layer: 'container',
      symptom: 'curl: (35) OpenSSL/3: error:0A00010B:SSL routines::wrong version number',
    });
  });

  it('speaking HTTP to a database warns but arrives', () => {
    const { graph, hosts } = world();
    const host = first(hosts);
    deploy(graph, database('db'), host, [pub(5432)]);
    const result = trace(graph, fromInternet(`http://${host.publicIp ?? ''}:5432`));
    expect(result.outcome).toEqual({ kind: 'reached', target: { type: 'service', id: 'db' } });
    expect(lastHop(result)).toMatchObject({
      status: 'warn',
      title: 'db speaks the postgres protocol, not HTTP',
    });
  });

  it('using the published host port from another container names the container port', () => {
    const { graph, hosts } = world();
    const host = first(hosts);
    const api = app('api');
    const web = app('web');
    deploy(graph, api, host);
    deploy(graph, web, host, [pub(8080, 3000)]);
    const result = trace(graph, fromService(api, 'http://web:8080'));
    expect(blockedWith(result)).toEqual({
      layer: 'container',
      symptom: 'Error: connect ECONNREFUSED 172.18.0.3:8080',
    });
    expect(lastHop(result).detail).toContain(
      '8080 is the published host port; other containers use the container port 3000.',
    );
  });
});

describe('trace: Docker DNS and localhost', () => {
  it('reaches a service by name on a shared Docker network', () => {
    const { graph, hosts } = world();
    const host = first(hosts);
    const api = app('api');
    const db = database('db');
    deploy(graph, api, host);
    deploy(graph, db, host);
    const result = trace(graph, fromService(api, 'postgres://db:5432/app'));
    expect(result.outcome).toEqual({ kind: 'reached', target: { type: 'service', id: 'db' } });
    expect(result.hops.map((hop) => hop.layer)).toEqual(['client', 'docker-dns', 'container']);
  });

  it('a service name does not resolve across servers', () => {
    const { graph, hosts } = world('aws', 'hetzner');
    const api = app('api');
    const db = database('db');
    deploy(graph, api, first(hosts));
    deploy(graph, db, second(hosts));
    const result = trace(graph, fromService(api, 'tcp://db:5432'));
    expect(blockedWith(result)).toEqual({
      layer: 'docker-dns',
      symptom: 'Error: getaddrinfo ENOTFOUND db',
    });
    expect(lastHop(result).title).toBe("Docker DNS can't see db from api");
    expect(lastHop(result).detail).toContain('db runs on hetzner, api runs on ec2');
  });

  it('suggests a private-network address when both servers share one', () => {
    const { graph, hosts } = world('hetzner', 'hetzner');
    const vpc = createPrivateNetwork('vpc', 'hetzner', graph, {
      id: () => 'vpc',
      secret: () => 's',
    });
    addNetwork(graph, vpc);
    for (const host of hosts) attachHost(graph, host.id, vpc.id);
    const api = app('api');
    const db = database('db');
    deploy(graph, api, first(hosts));
    deploy(graph, db, second(hosts));
    const fix = trace(graph, fromService(api, 'tcp://db:5432')).hops.at(-1)?.fix ?? '';
    expect(fix).toContain(
      `connect to ${second(hosts).interfaces[0]?.ip ?? ''}:5432 instead of the name`,
    );
  });

  it('two services on one server without a shared Docker network cannot resolve each other', () => {
    const { graph, hosts } = world();
    const host = first(hosts);
    const api = app('api');
    const db = database('db');
    deploy(graph, api, host);
    deploy(graph, db, host);
    if (db.placement) db.placement.dockerNetworkIds = [];
    const result = trace(graph, fromService(api, 'tcp://db:5432'));
    expect(blockedWith(result)).toEqual({
      layer: 'docker-dns',
      symptom: 'Error: getaddrinfo ENOTFOUND db',
    });
    expect(lastHop(result).title).toBe('api and db share no Docker network');
  });

  it('a target that is not deployed does not resolve', () => {
    const { graph, hosts } = world();
    const api = app('api');
    deploy(graph, api, first(hosts));
    graph.nodes.push(database('db'));
    const result = trace(graph, fromService(api, 'tcp://db:5432'));
    expect(blockedWith(result).layer).toBe('docker-dns');
    expect(lastHop(result).title).toBe("db isn't deployed");
  });

  it('localhost inside a container is the container itself', () => {
    const { graph, hosts } = world();
    const api = app('api');
    deploy(graph, api, first(hosts));
    const ok = trace(graph, fromService(api, 'http://localhost:3000'));
    expect(ok.outcome).toEqual({ kind: 'reached', target: { type: 'service', id: 'api' } });
    expect(ok.hops[1]).toMatchObject({
      layer: 'routing',
      title: 'localhost inside a container is the container itself',
    });
    expect(blockedWith(trace(graph, fromService(api, 'tcp://localhost:5432')))).toEqual({
      layer: 'container',
      symptom: 'Error: connect ECONNREFUSED 127.0.0.1:5432',
    });
  });

  it('a 127.0.0.1 listener is reachable from inside its own container', () => {
    const { graph, hosts } = world();
    const api = app('api');
    api.listen = [{ address: '127.0.0.1', port: 3000, protocol: 'http' }];
    deploy(graph, api, first(hosts));
    expect(trace(graph, fromService(api, 'http://127.0.0.1:3000')).outcome.kind).toBe('reached');
  });

  it('localhost from the internet is the client itself', () => {
    const { graph } = world();
    const result = trace(graph, fromInternet('http://localhost:3000'));
    expect(blockedWith(result)).toEqual({
      layer: 'routing',
      symptom: 'curl: (7) Failed to connect to localhost port 3000: Connection refused',
    });
    expect(lastHop(result).title).toBe('localhost is your own machine');
  });
});

describe('trace: DNS and Cloudflare', () => {
  it('a Docker service name does not resolve from the internet', () => {
    const { graph, hosts } = world();
    deploy(graph, database('postgres'), first(hosts));
    const result = trace(graph, fromInternet('postgres:5432'));
    expect(blockedWith(result)).toEqual({
      layer: 'dns',
      symptom: 'nc: getaddrinfo for host "postgres" port 5432: Name or service not known',
    });
    expect(lastHop(result).detail).toContain('Docker service name');
  });

  it("a server's name is not a DNS name", () => {
    const { graph, hosts } = world();
    const result = trace(graph, fromInternet(`http://${first(hosts).name}`));
    expect(blockedWith(result).symptom).toBe(
      `curl: (6) Could not resolve host: ${first(hosts).name}`,
    );
    expect(lastHop(result).detail).toContain("a server's name in this project");
  });

  it('distinguishes a missing zone from a missing record', () => {
    const { graph } = world();
    expect(lastHop(trace(graph, fromInternet('https://api.example.com'))).detail).toBe(
      'No DNS zone in this project covers api.example.com.',
    );
    addZone(graph, [['www', 'A', '203.0.113.1']]);
    const result = trace(graph, fromInternet('https://api.example.com'));
    expect(lastHop(result).detail).toBe('The example.com zone has no record for api.example.com.');
    expect(lastHop(result).title).toBe("api.example.com doesn't resolve");
    expect(result.hops.at(-1)).toMatchObject({ at: { type: 'dnsZone' } });
  });

  it('reports CNAME loops and CNAMEs that leave the project', () => {
    const { graph } = world();
    addZone(graph, [
      ['a', 'CNAME', 'b.example.com'],
      ['b', 'CNAME', 'a.example.com'],
      ['ext', 'CNAME', 'cdn.other.net'],
    ]);
    expect(lastHop(trace(graph, fromInternet('http://a.example.com'))).detail).toContain(
      'CNAME loop',
    );
    expect(lastHop(trace(graph, fromInternet('http://ext.example.com'))).detail).toBe(
      "ext.example.com is a CNAME to cdn.other.net, outside this project's zones; the trace can't follow it.",
    );
  });

  it('follows a plain A record, noting round-robin', () => {
    const { graph, hosts } = world();
    const host = first(hosts);
    deploy(graph, app('web'), host, [pub(80, 3000)]);
    addZone(graph, [
      ['www', 'A', host.publicIp ?? ''],
      ['www', 'A', '203.0.113.99'],
    ]);
    const result = trace(graph, fromInternet('http://www.example.com'));
    expect(result.outcome.kind).toBe('reached');
    expect(result.hops[1]?.detail).toContain('Round-robin across 2 addresses; tracing the first.');
  });

  it('Cloudflare only proxies HTTP(S) on its ports', () => {
    const { graph, hosts } = world();
    addZone(graph, [['@', 'A', first(hosts).publicIp ?? '', true]]);
    const ssh = trace(graph, fromInternet('ssh root@example.com'));
    expect(blockedWith(ssh)).toEqual({
      layer: 'cdn',
      symptom: 'ssh: connect to host example.com port 22: Connection timed out',
    });
    expect(lastHop(ssh).title).toBe("Cloudflare doesn't proxy ssh on port 22");
    expect(blockedWith(trace(graph, fromInternet('http://example.com:3000'))).layer).toBe('cdn');
  });

  it('after the CDN hop failures look like Cloudflare errors', () => {
    const { graph, hosts } = world('aws');
    const host = first(hosts);
    const web = app('web');
    deploy(graph, web, host, [pub(80, 3000)]);
    addZone(graph, [['@', 'A', host.publicIp ?? '', true]]);

    const blocked = trace(graph, fromInternet('http://example.com'));
    expect(blockedWith(blocked)).toEqual({
      layer: 'cloud-firewall',
      symptom: 'Error 522: Connection timed out',
    });
    expect(blocked.hops.map((hop) => hop.layer).slice(0, 3)).toEqual(['client', 'dns', 'cdn']);

    allowIn(host, 80);
    expect(trace(graph, fromInternet('http://example.com')).outcome.kind).toBe('reached');

    web.listen = [{ address: '0.0.0.0', port: 4000, protocol: 'http' }];
    expect(blockedWith(trace(graph, fromInternet('http://example.com'))).symptom).toBe(
      'Error 521: Web server is down',
    );

    web.listen = [{ address: '0.0.0.0', port: 3000, protocol: 'http' }];
    allowIn(host, 443);
    deploy(graph, web, host, [pub(80, 3000), pub(443, 3000)]);
    expect(blockedWith(trace(graph, fromInternet('https://example.com'))).symptom).toBe(
      'Error 525: SSL handshake failed',
    );
  });

  it('warns when the origin firewall allows only some Cloudflare ranges', () => {
    const { graph, hosts } = world('aws');
    const host = first(hosts);
    deploy(graph, app('web'), host, [pub(80, 3000)]);
    addZone(graph, [['@', 'A', host.publicIp ?? '', true]]);
    allowIn(host, 80, '173.245.48.0/20');
    const result = trace(graph, fromInternet('http://example.com'));
    expect(result.outcome.kind).toBe('reached');
    expect(result.hops.find((hop) => hop.layer === 'cloud-firewall')).toMatchObject({
      status: 'warn',
      title: 'Security group on ec2 allows only some Cloudflare ranges',
    });
  });

  it('the origin firewall must allow Cloudflare, not the client', () => {
    const { graph, hosts } = world('aws');
    const host = first(hosts);
    deploy(graph, app('web'), host, [pub(80, 3000)]);
    addZone(graph, [['@', 'A', host.publicIp ?? '', true]]);
    allowIn(host, 80, '192.0.2.10/32');
    const result = trace(graph, {
      source: { kind: 'laptop', ip: '192.0.2.10' },
      target: 'http://example.com',
    });
    expect(blockedWith(result).layer).toBe('cloud-firewall');
    expect(lastHop(result).title).toContain('from Cloudflare');
  });
});

describe('trace: routing by IP', () => {
  it('private addresses are not routable from the internet', () => {
    const { graph, hosts } = world('hetzner', 'hetzner');
    const vpc = createPrivateNetwork('vpc', 'hetzner', graph, {
      id: () => 'vpc',
      secret: () => 's',
    });
    addNetwork(graph, vpc);
    attachHost(graph, second(hosts).id, vpc.id);
    const ip = second(hosts).interfaces[0]?.ip ?? '';
    const result = trace(graph, fromInternet(`tcp://${ip}:5432`));
    expect(blockedWith(result)).toEqual({
      layer: 'routing',
      symptom: `nc: connect to ${ip} port 5432 (tcp) failed: Connection timed out`,
    });
    expect(lastHop(result).title).toBe(`${ip} is a private address on vpc`);
  });

  it('a sender that is not on the network cannot reach its addresses', () => {
    const { graph, hosts } = world('hetzner', 'hetzner');
    const vpc = createPrivateNetwork('vpc', 'hetzner', graph, {
      id: () => 'vpc',
      secret: () => 's',
    });
    addNetwork(graph, vpc);
    attachHost(graph, second(hosts).id, vpc.id);
    const api = app('api');
    deploy(graph, api, first(hosts));
    const ip = second(hosts).interfaces[0]?.ip ?? '';
    const result = trace(graph, fromService(api, `tcp://${ip}:5432`));
    expect(blockedWith(result)).toEqual({
      layer: 'routing',
      symptom: `Error: connect ETIMEDOUT ${ip}:5432`,
    });
    expect(lastHop(result)).toMatchObject({ title: "hetzner isn't on vpc" });
    expect(result.hops.at(-1)?.fix).toBe('Attach hetzner to vpc in its Networks tab.');
  });

  it('a VPC on AWS applies the security group to private traffic, other providers do not', () => {
    const { graph, hosts } = world('aws', 'aws');
    const vpc = createPrivateNetwork('vpc', 'aws', graph, { id: () => 'vpc', secret: () => 's' });
    addNetwork(graph, vpc);
    for (const host of hosts) attachHost(graph, host.id, vpc.id);
    const api = app('api');
    const db = database('db');
    deploy(graph, api, first(hosts));
    deploy(graph, db, second(hosts), [pub(5432, 5432, '0.0.0.0')]);
    const ip = second(hosts).interfaces[0]?.ip ?? '';
    const blocked = trace(graph, fromService(api, `tcp://${ip}:5432`));
    expect(blockedWith(blocked).layer).toBe('cloud-firewall');
    expect(lastHop(blocked).title).toContain(
      `from ${first(hosts).name} (${first(hosts).interfaces[0]?.ip ?? ''})`,
    );
    allowIn(second(hosts), 5432, '10.0.0.0/16');
    expect(trace(graph, fromService(api, `tcp://${ip}:5432`)).outcome.kind).toBe('reached');
  });

  it('a Hetzner Cloud Firewall only filters public traffic', () => {
    const { graph, hosts } = world('hetzner', 'hetzner');
    const vpc = createPrivateNetwork('vpc', 'hetzner', graph, {
      id: () => 'vpc',
      secret: () => 's',
    });
    addNetwork(graph, vpc);
    for (const host of hosts) attachHost(graph, host.id, vpc.id);
    second(hosts).cloudFirewall.enabled = true;
    const api = app('api');
    deploy(graph, api, first(hosts));
    deploy(graph, database('db'), second(hosts), [pub(5432)]);
    const ip = second(hosts).interfaces[0]?.ip ?? '';
    const result = trace(graph, fromService(api, `tcp://${ip}:5432`));
    expect(result.outcome.kind).toBe('reached');
    expect(
      result.hops.find((hop) => hop.layer === 'routing' && hop.title.includes('→'))?.detail,
    ).toContain('Hetzner Cloud Firewalls only filter public traffic.');
    const publicTry = trace(graph, fromService(api, `tcp://${second(hosts).publicIp ?? ''}:5432`));
    expect(blockedWith(publicTry).layer).toBe('cloud-firewall');
  });

  it('a container IP is reachable only from its own Docker network, with a warning', () => {
    const { graph, hosts } = world('hetzner', 'hetzner');
    const api = app('api');
    const web = app('web');
    deploy(graph, api, first(hosts));
    deploy(graph, web, first(hosts));
    const webIp = '172.18.0.3';
    const direct = trace(graph, fromService(api, `http://${webIp}:3000`));
    expect(direct.outcome.kind).toBe('reached');
    expect(direct.hops.find((hop) => hop.layer === 'docker-network')).toMatchObject({
      status: 'warn',
      title: 'Direct container IP of web',
      fix: 'Use the service name web instead.',
    });

    const other = app('other');
    deploy(graph, other, second(hosts));
    const result = trace(graph, fromService(other, `http://${webIp}:3000`));
    expect(blockedWith(result).layer).toBe('routing');
    expect(lastHop(result).title).toBe(`${webIp} is a Docker-internal address of web on hetzner`);
    expect(blockedWith(trace(graph, fromInternet(`http://${webIp}:3000`))).symptom).toContain(
      'timed out',
    );
  });

  it('an IP no server owns points at a stale record', () => {
    const { graph } = world();
    const stale = trace(graph, fromInternet('http://203.0.113.99'));
    expect(blockedWith(stale)).toEqual({
      layer: 'routing',
      symptom: 'curl: (28) Failed to connect to 203.0.113.99 port 80: Connection timed out',
    });
    expect(lastHop(stale).title).toBe('No server in this project has 203.0.113.99');
    expect(lastHop(stale).detail).toContain('stale');
    expect(lastHop(trace(graph, fromInternet('http://10.9.9.9'))).detail).not.toContain('stale');
  });
});

describe('trace: WireGuard', () => {
  function tunnelWorld() {
    const { graph, hosts } = world('aws', 'hetzner');
    const wg = createPrivateNetwork('wireguard', null, graph, {
      id: () => 'wg',
      secret: () => 's',
    });
    addNetwork(graph, wg);
    for (const host of hosts) attachHost(graph, host.id, wg.id);
    const api = app('api');
    const db = database('db');
    deploy(graph, api, first(hosts));
    const dbHost = second(hosts);
    deploy(graph, db, dbHost, [pub(5432, 5432, dbHost.interfaces[0]?.ip ?? '')]);
    return { graph, api, dbHost, ip: dbHost.interfaces[0]?.ip ?? '' };
  }

  it('reaches a database over the tunnel', () => {
    const { graph, api, ip } = tunnelWorld();
    const result = trace(graph, fromService(api, `postgres://${ip}:5432/app`));
    expect(result.outcome).toEqual({ kind: 'reached', target: { type: 'service', id: 'db' } });
    expect(result.hops.map((hop) => hop.layer)).toEqual([
      'client',
      'routing',
      'tunnel',
      'host-firewall',
      'docker-publish',
      'container',
    ]);
  });

  it('blocks when the endpoint firewall does not allow 51820/udp from the peer', () => {
    const { graph, api, dbHost, ip } = tunnelWorld();
    dbHost.cloudFirewall.enabled = true;
    const result = trace(graph, fromService(api, `tcp://${ip}:5432`));
    expect(blockedWith(result)).toEqual({
      layer: 'tunnel',
      symptom: `Error: connect ETIMEDOUT ${ip}:5432`,
    });
    expect(lastHop(result).title).toBe("WireGuard handshake can't reach hetzner");
    expect(lastHop(result).detail).toContain("Cloud Firewall doesn't allow 51820/udp from ec2");
  });

  it('fails when neither server has a public IP', () => {
    const { graph, api, dbHost, ip } = tunnelWorld();
    dbHost.publicIp = null;
    for (const host of graph.hosts) host.publicIp = null;
    const result = trace(graph, fromService(api, `tcp://${ip}:5432`));
    expect(lastHop(result).title).toBe('Neither ec2 nor hetzner has a public IP');
    expect(blockedWith(result).layer).toBe('tunnel');
  });
});

describe('trace: reverse proxy', () => {
  function proxied(engine: 'caddy' | 'nginx' | 'traefik' = 'caddy') {
    const { graph, hosts } = world();
    const host = first(hosts);
    const api = app('api');
    const gateway = proxy('gw', [{ host: 'api.example.com', target: api }], engine);
    gateway.listen = [
      { address: '0.0.0.0', port: 80, protocol: 'http' },
      { address: '0.0.0.0', port: 443, protocol: 'http' },
    ];
    deploy(graph, gateway, host, [pub(80), pub(443)]);
    deploy(graph, api, host);
    addZone(graph, [['api', 'A', host.publicIp ?? '']]);
    return { graph, host, api, gateway };
  }

  it('routes by Host header to the upstream through Docker DNS', () => {
    const { graph } = proxied();
    const result = trace(graph, fromInternet('https://api.example.com/users'));
    expect(result.outcome).toEqual({ kind: 'reached', target: { type: 'service', id: 'api' } });
    expect(result.hops.map((hop) => hop.layer).slice(-4)).toEqual([
      'docker-publish',
      'proxy',
      'docker-dns',
      'container',
    ]);
    expect(result.hops.find((hop) => hop.layer === 'proxy')?.title).toBe(
      'gw routes api.example.com/ → api:3000',
    );
  });

  it('a request by IP has the wrong Host header; every engine fails differently', () => {
    const caddy = proxied('caddy');
    const ip = caddy.host.publicIp ?? '';
    const https = trace(caddy.graph, fromInternet(`https://${ip}`));
    expect(blockedWith(https)).toEqual({
      layer: 'proxy',
      symptom: `curl: (35) TLS alert, internal error (Caddy has no certificate for ${ip})`,
    });
    expect(lastHop(https).detail).toContain(`You connected by IP, so the Host header is ${ip}`);
    expect(blockedWith(trace(caddy.graph, fromInternet(`http://${ip}`))).symptom).toBe(
      `HTTP/1.1 200 OK with an empty body (Caddy has no site for ${ip})`,
    );
    const nginx = proxied('nginx');
    expect(
      blockedWith(trace(nginx.graph, fromInternet(`http://${nginx.host.publicIp ?? ''}`))).symptom,
    ).toBe('curl: (52) Empty reply from server (nginx catch-all: return 444)');
    const traefik = proxied('traefik');
    expect(
      blockedWith(trace(traefik.graph, fromInternet(`http://${traefik.host.publicIp ?? ''}`)))
        .symptom,
    ).toBe('404 page not found');
  });

  it('nginx rejects the TLS handshake for an unknown name instead of serving the first site', () => {
    const nginx = proxied('nginx');
    nginx.gateway.tls = 'auto';
    const ip = nginx.host.publicIp ?? '';
    const byIp = trace(nginx.graph, fromInternet(`https://${ip}`));
    expect(blockedWith(byIp)).toEqual({
      layer: 'proxy',
      symptom: 'curl: (35) OpenSSL/3: error:0A000458:SSL routines::tlsv1 unrecognized name',
    });
    expect(lastHop(byIp).title).toBe(`gw has no certificate for ${ip}`);
    expect(trace(nginx.graph, fromInternet('https://api.example.com')).outcome.kind).toBe(
      'reached',
    );
  });

  it('a catch-all route answers plain HTTP for any host, but there is no certificate for it on 443', () => {
    for (const engine of ['caddy', 'nginx'] as const) {
      const { graph, host, api, gateway } = proxied(engine);
      gateway.tls = 'auto';
      gateway.routes = [
        { id: 'catch-all', host: '', pathPrefix: '/', targetId: api.id, targetPort: 3000 },
      ];
      const ip = host.publicIp ?? '';
      expect(trace(graph, fromInternet(`http://${ip}`)).outcome.kind).toBe('reached');
      expect(blockedWith(trace(graph, fromInternet(`https://${ip}`))).layer).toBe('proxy');
    }
  });

  it('prefers an exact host over a wildcard over an empty host, then the longest prefix', () => {
    const { graph, hosts } = world();
    const host = first(hosts);
    const [exact, wild, any, deep] = [app('exact'), app('wild'), app('any'), app('deep')];
    const gateway = proxy('gw', [
      { target: any },
      { host: '*.example.com', target: wild },
      { host: 'a.example.com', target: exact },
      { host: 'a.example.com', pathPrefix: '/deep', target: deep },
    ]);
    deploy(graph, gateway, host, [pub(80)]);
    for (const node of [exact, wild, any, deep]) deploy(graph, node, host);
    const ip = host.publicIp ?? '';
    addZone(graph, [
      ['*', 'A', ip],
      ['a', 'A', ip],
      ['b.c', 'A', ip],
    ]);
    const reached = (url: string): string | undefined => {
      const { outcome } = trace(graph, fromInternet(url));
      return outcome.kind === 'reached' && outcome.target.type === 'service'
        ? outcome.target.id
        : undefined;
    };
    expect(reached('http://a.example.com/')).toBe('exact');
    expect(reached('http://a.example.com/deep/x')).toBe('deep');
    expect(reached('http://z.example.com/')).toBe('wild');
    expect(reached('http://b.c.example.com/')).toBe('any');
  });

  it('an upstream that cannot be reached is a 502', () => {
    const { graph, api } = proxied();
    api.listen = [{ address: '127.0.0.1', port: 3000, protocol: 'http' }];
    const result = trace(graph, fromInternet('http://api.example.com'));
    expect(blockedWith(result)).toEqual({
      layer: 'container',
      symptom: 'HTTP/1.1 502 Bad Gateway',
    });
    expect(result.hops.some((hop) => hop.layer === 'proxy' && hop.status === 'pass')).toBe(true);
  });

  it('an upstream on another server is a 502 with the Docker DNS explanation', () => {
    const { graph, hosts } = world('hetzner', 'hetzner');
    const api = app('api');
    const gateway = proxy('gw', [{ target: api }]);
    deploy(graph, gateway, first(hosts), [pub(80)]);
    deploy(graph, api, second(hosts));
    const result = trace(graph, fromInternet(`http://${first(hosts).publicIp ?? ''}`));
    expect(blockedWith(result)).toEqual({
      layer: 'docker-dns',
      symptom: 'HTTP/1.1 502 Bad Gateway',
    });
  });

  describe('an upstream on another server', () => {
    function split(publishOn: 'private' | 'none' | 'wrong-port') {
      const { graph, hosts } = world('hetzner', 'hetzner');
      const [one, two] = [first(hosts), second(hosts)];
      const vpc = createPrivateNetwork('vpc', 'hetzner', graph, {
        id: () => 'vpc-1',
        secret: () => 's',
      });
      addNetwork(graph, vpc);
      attachHost(graph, one.id, vpc.id);
      attachHost(graph, two.id, vpc.id);
      allowIn(one, 80);
      allowIn(one, 443);
      const api = app('api');
      const gateway = proxy('gw', [{ target: api }]);
      const ip = first(two.interfaces).ip;
      deploy(graph, gateway, one, [pub(80), pub(443)]);
      const published = {
        private: [pub(3000, 3000, ip)],
        'wrong-port': [pub(3001, 3001, ip)],
        none: [],
      }[publishOn];
      deploy(graph, api, two, published);
      return { graph, one, ip };
    }

    it('is reached over the private network when the upstream publishes its port there', () => {
      const { graph, one, ip } = split('private');
      const result = trace(graph, fromInternet(`http://${one.publicIp ?? ''}`));
      expect(result.outcome).toEqual({ kind: 'reached', target: { type: 'service', id: 'api' } });
      expect(result.hops.some((hop) => hop.title.includes(ip))).toBe(true);
    });

    it('keeps the Docker DNS explanation when nothing is published on the private address', () => {
      for (const publishOn of ['none', 'wrong-port'] as const) {
        const { graph, one } = split(publishOn);
        const result = trace(graph, fromInternet(`http://${one.publicIp ?? ''}`));
        expect(blockedWith(result).layer).toBe('docker-dns');
      }
    });
  });

  it('a route to a service that is not deployed is a 502', () => {
    const { graph, hosts } = world();
    const api = app('api');
    graph.nodes.push(api);
    const gateway = proxy('gw', [{ target: api }]);
    deploy(graph, gateway, first(hosts), [pub(80)]);
    expect(
      blockedWith(trace(graph, fromInternet(`http://${first(hosts).publicIp ?? ''}`))).symptom,
    ).toBe('HTTP/1.1 502 Bad Gateway');
  });

  it('proxies that route to each other loop', () => {
    const { graph, hosts } = world();
    const host = first(hosts);
    const a = proxy('a');
    const b = proxy('b');
    a.routes = [{ id: 'r1', host: '', pathPrefix: '/', targetId: 'b', targetPort: 80 }];
    b.routes = [{ id: 'r2', host: '', pathPrefix: '/', targetId: 'a', targetPort: 80 }];
    deploy(graph, a, host, [pub(80)]);
    deploy(graph, b, host);
    const result = trace(graph, fromInternet(`http://${host.publicIp ?? ''}`));
    expect(blockedWith(result).layer).toBe('proxy');
    expect(lastHop(result).title).toBe('Proxy loop');
  });

  describe('load-balanced pools', () => {
    function pool(deployApi2: boolean) {
      const { graph, host, api, gateway } = proxied();
      const api2 = app('api-2');
      gateway.routes.push({
        id: 'gw-route-pool',
        host: 'api.example.com',
        pathPrefix: '/',
        targetId: api2.id,
        targetPort: 3000,
      });
      gateway.loadBalancing.policy = 'least-connections';
      if (deployApi2) deploy(graph, api2, host);
      else graph.nodes.push(api2);
      return { graph, api, api2 };
    }

    it('adds a pass hop naming every member and the policy', () => {
      const { graph } = pool(true);
      const result = trace(graph, fromInternet('https://api.example.com/'));
      expect(result.outcome).toEqual({ kind: 'reached', target: { type: 'service', id: 'api' } });
      expect(result.hops.find((hop) => hop.title.includes('balances'))).toMatchObject({
        layer: 'proxy',
        status: 'pass',
        detail: 'Load-balanced (least-connections) across api, api-2.',
      });
      expect(result.hops.some((hop) => hop.status !== 'pass')).toBe(false);
    });

    it('warns about an unreachable member but still reaches the other one', () => {
      const { graph } = pool(false);
      const result = trace(graph, fromInternet('https://api.example.com/'));
      expect(result.outcome).toEqual({ kind: 'reached', target: { type: 'service', id: 'api' } });
      const warning = result.hops.find((hop) => hop.status === 'warn');
      expect(warning).toMatchObject({
        layer: 'proxy',
        title: 'Pool member api-2 is unreachable',
        at: { type: 'service', id: 'api-2' },
      });
    });

    it('continues through the second member when the first one is dead', () => {
      const { graph, api } = pool(true);
      api.placement = null;
      const result = trace(graph, fromInternet('https://api.example.com/'));
      expect(result.outcome).toEqual({ kind: 'reached', target: { type: 'service', id: 'api-2' } });
      expect(result.hops.find((hop) => hop.status === 'warn')?.title).toBe(
        'Pool member api is unreachable',
      );
    });

    it('is blocked with the first member failure when nobody is reachable', () => {
      const { graph, api } = pool(false);
      api.placement = null;
      const result = trace(graph, fromInternet('https://api.example.com/'));
      expect(blockedWith(result)).toEqual({
        layer: 'docker-dns',
        symptom: 'HTTP/1.1 502 Bad Gateway',
      });
      expect(lastHop(result).title).toBe("api isn't deployed");
    });

    it('does not pool routes that differ in path prefix', () => {
      const { graph, api2 } = pool(true);
      const gateway = graph.nodes.find((node) => node.kind === 'proxy');
      if (gateway?.kind !== 'proxy') throw new Error('proxy expected');
      const pooled = gateway.routes.find((route) => route.targetId === api2.id);
      if (pooled === undefined) throw new Error('route expected');
      pooled.pathPrefix = '/v2';
      const result = trace(graph, fromInternet('https://api.example.com/'));
      expect(result.hops.some((hop) => hop.title.includes('balances'))).toBe(false);
    });
  });
});
