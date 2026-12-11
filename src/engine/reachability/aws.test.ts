import { describe, expect, it } from 'vitest';
import { createDnsZone, createHost, createManagedDatabase } from '../graph/factories';
import { placeService } from '../graph/topology';
import type { Host } from '../model/types';
import {
  allowIn,
  app,
  AwsLab as Lab,
  database,
  deploy,
  fromInternet,
  graphOf,
  pub,
} from '../testing';
import { createCounterRandom } from '../counterRandom';
import { trace } from './trace';
import type { TraceRequest, TraceResult } from './types';

function need<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`${what} expected`);
  return value;
}

const layers = (result: TraceResult): string[] => result.hops.map((hop) => hop.layer);

describe('AWS subnets and the internet gateway', () => {
  it('a public instance with a public IP is reachable through its public subnet', () => {
    const lab = new Lab();
    const web = lab.ec2('web-1', 'public-a');
    const api = app('api');
    deploy(lab.graph, api, web, [pub(3000)]);
    allowIn(web, 3000);
    const result = trace(lab.graph, fromInternet(`http://${web.publicIp ?? ''}:3000`));
    expect(result.outcome.kind).toBe('reached');
    expect(
      result.hops.find((hop) => hop.layer === 'routing' && hop.title.includes('internet gateway')),
    ).toMatchObject({ status: 'pass', title: 'public-a routes 0.0.0.0/0 to the internet gateway' });
  });

  it('the same instance in a private subnet is not reachable although it has a public IP', () => {
    const lab = new Lab();
    const web = lab.ec2('web-1', 'private-a');
    deploy(lab.graph, app('api'), web, [pub(3000)]);
    allowIn(web, 3000);
    const result = trace(lab.graph, fromInternet(`http://${web.publicIp ?? ''}:3000`));
    expect(result.outcome).toMatchObject({ kind: 'blocked' });
    expect(result.hops.at(-1)).toMatchObject({ layer: 'routing', status: 'fail' });
    expect(result.hops.at(-1)?.detail).toContain(
      'public subnet is simply one whose route table sends 0.0.0.0/0 to an internet gateway',
    );
    expect(layers(result)).not.toContain('cloud-firewall');
  });

  it('a route to an internet gateway that was never attached leads nowhere', () => {
    const lab = new Lab();
    const web = lab.ec2('web-1', 'public-a');
    deploy(lab.graph, app('api'), web, [pub(3000)]);
    allowIn(web, 3000);
    lab.vpc.internetGateway = false;
    const result = trace(lab.graph, fromInternet(`http://${web.publicIp ?? ''}:3000`));
    expect(result.hops.at(-1)?.detail).toContain('has none attached');
  });

  it('keeps legacy EC2 instances without a VPC reachable as before', () => {
    const graph = graphOf();
    const host = createHost('aws', graph, createCounterRandom());
    graph.hosts.push(host);
    deploy(graph, app('api'), host, [pub(3000)]);
    allowIn(host, 3000);
    expect(trace(graph, fromInternet(`http://${host.publicIp ?? ''}:3000`)).outcome.kind).toBe(
      'reached',
    );
  });
});

describe('security group references', () => {
  function twoInstances(source: string): { lab: Lab; web: Host; api: Host; request: TraceRequest } {
    const lab = new Lab();
    const web = lab.ec2('web-1', 'public-a');
    const api = lab.ec2('api-1', 'private-a', { publicIp: false });
    const caller = app('caller');
    deploy(lab.graph, caller, web);
    deploy(lab.graph, app('api'), api, [pub(3000)]);
    api.cloudFirewall.inbound = [
      { id: 'r', ports: { from: 3000, to: 3000 }, protocol: 'tcp', source, description: 'API' },
    ];
    const ip = need(api.interfaces[0], 'interface').ip;
    return {
      lab,
      web,
      api,
      request: { source: { kind: 'service', nodeId: caller.id }, target: `http://${ip}:3000` },
    };
  }

  it('lets the instances of the named group in over their private addresses', () => {
    const { lab, request } = twoInstances('sg:web-1');
    const result = trace(lab.graph, request);
    expect(result.outcome.kind).toBe('reached');
    expect(result.hops.find((hop) => hop.layer === 'cloud-firewall')?.title).toBe(
      'Security group on api-1 allows 3000/tcp from the security group of web-1',
    );
  });

  it('blocks everyone else and tells how to fix it with the group', () => {
    const { lab, request } = twoInstances('sg:alb');
    const result = trace(lab.graph, request);
    expect(result.outcome.kind).toBe('blocked');
    expect(result.hops.at(-1)?.fix).toContain('sg:web-1');
  });

  it('a CIDR of the VPC works as well', () => {
    const { lab, request } = twoInstances('10.0.0.0/16');
    expect(trace(lab.graph, request).outcome.kind).toBe('reached');
  });

  it('a group name does not help a client that comes through the public address', () => {
    const lab = new Lab();
    const web = lab.ec2('web-1', 'public-a');
    web.cloudFirewall.inbound = [
      {
        id: 'r',
        ports: { from: 3000, to: 3000 },
        protocol: 'tcp',
        source: 'sg:web-1',
        description: '',
      },
    ];
    deploy(lab.graph, app('api'), web, [pub(3000)]);
    expect(trace(lab.graph, fromInternet(`http://${web.publicIp ?? ''}:3000`)).outcome.kind).toBe(
      'blocked',
    );
  });

  it('renaming a server rewrites the groups that name it', async () => {
    const { lab, web, api } = twoInstances('sg:web-1');
    const { renameHost } = await import('../graph/topology');
    expect(renameHost(lab.graph, web.id, 'frontend').ok).toBe(true);
    expect(need(api.cloudFirewall.inbound[0], 'rule').source).toBe('sg:frontend');
  });
});

describe('Application Load Balancer', () => {
  /** An ALB in front of an instance in a private subnet that accepts :3000 from the ALB's group. */
  function albLab(): { lab: Lab; alb: Host; target: Host } {
    const lab = new Lab();
    const target = lab.ec2('app-1', 'private-a', { publicIp: false });
    const api = app('api');
    api.healthcheck = { path: '/health', intervalSec: 10 };
    deploy(lab.graph, api, target, [pub(3000)]);
    target.cloudFirewall.inbound = [
      {
        id: 'r',
        ports: { from: 3000, to: 3000 },
        protocol: 'tcp',
        source: 'sg:alb',
        description: '',
      },
    ];
    const alb = lab.alb(target);
    lab.cname(alb);
    return { lab, alb, target };
  }

  it('sends https://app.example.com through the ALB to an instance in a private subnet', () => {
    const { lab, target } = albLab();
    const result = trace(lab.graph, fromInternet('https://app.example.com'));
    expect(result.outcome).toMatchObject({ kind: 'reached', target: { type: 'service' } });
    expect(layers(result)).toEqual([
      'client',
      'dns',
      'routing',
      'cloud-firewall',
      'load-balancer',
      'load-balancer',
      'routing',
      'cloud-firewall',
      'host-firewall',
      'docker-publish',
      'container',
    ]);
    expect(result.hops.find((hop) => hop.layer === 'load-balancer')?.title).toContain(
      'terminates TLS for app.example.com',
    );
    expect(result.hops.at(-4)?.title).toBe(
      'Security group on app-1 allows 3000/tcp from the security group of alb',
    );
    expect(target.publicIp).toBeNull();
  });

  it('the target is not reachable from the internet at all', () => {
    const { lab, target } = albLab();
    target.publicIp = '203.0.113.50';
    const result = trace(lab.graph, fromInternet('http://203.0.113.50:3000'));
    expect(result.outcome.kind).toBe('blocked');
    expect(result.hops.at(-1)?.layer).toBe('routing');
  });

  it('fails open when every target is unhealthy: a security group that drops the ALB is a 504, not a 502', () => {
    const { lab, target } = albLab();
    need(target.cloudFirewall.inbound[0], 'rule').source = '1.2.3.0/24';
    const result = trace(lab.graph, fromInternet('https://app.example.com'));
    expect(result.outcome).toEqual({ kind: 'blocked', symptom: 'HTTP/1.1 504 Gateway Time-out' });
    const failOpen = result.hops.find((hop) => hop.title.endsWith('fails open'));
    expect(failOpen?.status).toBe('warn');
    expect(failOpen?.fix).toContain('sg:alb');
    expect(failOpen?.docsUrl).toBe(
      'https://docs.aws.amazon.com/elasticloadbalancing/latest/application/target-group-health-checks.html',
    );
    expect(result.hops.some((hop) => hop.title.startsWith('No healthy target'))).toBe(false);
  });

  it('fails open onto a target that refuses the connection: 502', () => {
    const { lab, target } = albLab();
    const api = lab.graph.nodes.find((node) => node.name === 'api');
    if (api === undefined || api.kind !== 'app') throw new Error('api expected');
    api.listen = [{ address: '0.0.0.0', port: 3999, protocol: 'http' }];
    expect(target.cloudFirewall.inbound).toHaveLength(1);
    const result = trace(lab.graph, fromInternet('https://app.example.com'));
    expect(result.outcome).toEqual({ kind: 'blocked', symptom: 'HTTP/1.1 502 Bad Gateway' });
    expect(result.hops.some((hop) => hop.title.endsWith('fails open'))).toBe(true);
  });

  it('answers 503 for a target group without targets', () => {
    const { lab, alb } = albLab();
    need(alb.listeners[0], 'listener').targets = [];
    const result = trace(lab.graph, fromInternet('https://app.example.com'));
    expect(result.outcome).toEqual({
      kind: 'blocked',
      symptom: 'HTTP/1.1 503 Service Temporarily Unavailable',
    });
  });

  it('serves the next healthy target and warns about the unhealthy one', () => {
    const { lab, alb } = albLab();
    const second = lab.ec2('app-2', 'private-b', { publicIp: false });
    deploy(lab.graph, app('api-2'), second, []);
    second.cloudFirewall.inbound = [];
    need(alb.listeners[0], 'listener').targets.unshift({ hostId: second.id, port: 3000 });
    const result = trace(lab.graph, fromInternet('https://app.example.com'));
    expect(result.outcome.kind).toBe('reached');
    expect(
      result.hops.some((hop) => hop.status === 'warn' && hop.title === 'Target app-2 is unhealthy'),
    ).toBe(true);
  });

  it('has no listener on a port nobody configured: the connection times out', () => {
    const { lab, alb } = albLab();
    allowIn(alb, 8443);
    const result = trace(lab.graph, fromInternet('https://app.example.com:8443'));
    expect(result.outcome).toMatchObject({
      kind: 'blocked',
      symptom: 'curl: (28) Failed to connect to app.example.com port 8443: Connection timed out',
    });
    expect(result.hops.at(-1)?.title).toBe('alb has no listener on port 8443');
  });

  it('fails the TLS check when the certificate is missing or for another name', () => {
    const { lab, alb } = albLab();
    const listener = need(alb.listeners[0], 'listener');
    listener.certificateDomain = null;
    const none = trace(lab.graph, fromInternet('https://app.example.com'));
    expect(none.outcome).toMatchObject({
      kind: 'blocked',
      symptom:
        "curl: (60) SSL: no alternative certificate subject name matches target host name 'app.example.com'",
    });
    listener.certificateDomain = 'other.example.com';
    expect(trace(lab.graph, fromInternet('https://app.example.com')).outcome.kind).toBe('blocked');
    listener.certificateDomain = '*.example.com';
    expect(trace(lab.graph, fromInternet('https://app.example.com')).outcome.kind).toBe('reached');
  });

  it('a wildcard certificate covers one label only', () => {
    const { lab, alb } = albLab();
    need(alb.listeners[0], 'listener').certificateDomain = '*.example.com';
    expect(trace(lab.graph, fromInternet('https://a.b.example.com')).outcome.kind).toBe('blocked');
  });

  it('answers a plain http request to an HTTPS listener with nothing useful', () => {
    const { lab } = albLab();
    const result = trace(lab.graph, fromInternet('http://app.example.com:443'));
    expect(result.outcome.kind).toBe('blocked');
  });

  it('redirects HTTP to HTTPS on its own and continues over 443', () => {
    const { lab, alb } = albLab();
    alb.listeners.push({
      id: 'l80',
      port: 80,
      protocol: 'http',
      certificateDomain: null,
      redirectToHttps: true,
      targets: [],
      healthCheckPath: '/',
    });
    const result = trace(lab.graph, fromInternet('http://app.example.com'));
    expect(result.outcome.kind).toBe('reached');
    expect(
      result.hops.some((hop) => hop.status === 'warn' && hop.title.includes('answers 301')),
    ).toBe(true);
  });

  it("blocks 80 when the ALB's security group allows only 443", () => {
    const { lab, alb } = albLab();
    alb.cloudFirewall.inbound = alb.cloudFirewall.inbound.filter((rule) => rule.ports.from !== 80);
    const result = trace(lab.graph, fromInternet('http://app.example.com'));
    expect(result.hops.at(-1)).toMatchObject({ layer: 'cloud-firewall', status: 'fail' });
  });

  it('an internal ALB (no public subnet) is not reachable from the internet', () => {
    const { lab } = albLab();
    for (const subnet of lab.vpc.subnets) subnet.route = 'none';
    const result = trace(lab.graph, fromInternet('https://app.example.com'));
    expect(result.hops.at(-1)?.title).toContain('resolves to a private address');
  });

  it('resolves the ALB DNS name typed directly, with a certificate mismatch', () => {
    const { lab, alb } = albLab();
    const result = trace(lab.graph, fromInternet(`https://${alb.endpoint ?? ''}`));
    expect(result.outcome.kind).toBe('blocked');
    expect(result.hops.at(-1)?.title).toContain("doesn't cover");
  });
});

describe('ALB behind Cloudflare', () => {
  function proxiedAlb(): { lab: Lab; alb: Host; zone: ReturnType<typeof createDnsZone> } {
    const lab = new Lab();
    const target = lab.ec2('app-1', 'private-a', { publicIp: false });
    deploy(lab.graph, app('api'), target, [pub(3000)]);
    target.cloudFirewall.inbound = [
      {
        id: 'r',
        ports: { from: 3000, to: 3000 },
        protocol: 'tcp',
        source: 'sg:alb',
        description: '',
      },
    ];
    const alb = lab.alb(target);
    const zone = createDnsZone('cloudflare', lab.graph, lab.random);
    zone.records.push({
      id: 'r',
      name: 'app',
      type: 'CNAME',
      value: alb.endpoint ?? '',
      ttl: 1,
      proxied: true,
    });
    lab.graph.dnsZones.push(zone);
    return { lab, alb, zone };
  }

  it('Full accepts the ALB; a certificate for another name warns in Full and fails in strict with 526', () => {
    const { lab, alb, zone } = proxiedAlb();
    expect(trace(lab.graph, fromInternet('https://app.example.com')).outcome.kind).toBe('reached');
    need(alb.listeners[0], 'listener').certificateDomain = 'other.example.com';
    expect(trace(lab.graph, fromInternet('https://app.example.com')).outcome.kind).toBe('reached');
    need(zone.cloudflare ?? undefined, 'settings').sslMode = 'strict';
    expect(trace(lab.graph, fromInternet('https://app.example.com')).outcome).toEqual({
      kind: 'blocked',
      symptom: 'Error 526: Invalid SSL certificate',
    });
  });

  it('Flexible with an HTTP listener that redirects to HTTPS is a redirect loop', () => {
    const { lab, alb, zone } = proxiedAlb();
    need(zone.cloudflare ?? undefined, 'settings').sslMode = 'flexible';
    alb.listeners.push({
      id: 'l80',
      port: 80,
      protocol: 'http',
      certificateDomain: null,
      redirectToHttps: true,
      targets: [],
      healthCheckPath: '/',
    });
    const result = trace(lab.graph, fromInternet('https://app.example.com'));
    expect(result.outcome).toMatchObject({ kind: 'blocked' });
    expect(result.outcome.kind === 'blocked' && result.outcome.symptom).toContain(
      'ERR_TOO_MANY_REDIRECTS',
    );
  });
});

describe('RDS', () => {
  function rdsLab(): { lab: Lab; rds: Host; api: Host; callerId: string } {
    const lab = new Lab();
    const apiHost = lab.ec2('app-1', 'private-a', { publicIp: false });
    const caller = app('api');
    deploy(lab.graph, caller, apiHost, []);
    const rds = createManagedDatabase(lab.graph, lab.random);
    lab.graph.hosts.push(rds);
    const postgres = database('postgres');
    lab.graph.nodes.push(postgres);
    expect(placeService(lab.graph, postgres.id, rds.id).ok).toBe(true);
    return { lab, rds, api: apiHost, callerId: caller.id };
  }

  const fromApi = (callerId: string, endpoint: string): TraceRequest => ({
    source: { kind: 'service', nodeId: callerId },
    target: `postgres://${endpoint}:5432/app`,
  });

  it('resolves the endpoint to a private address inside the VPC and the security group lets the VPC in', () => {
    const { lab, rds, callerId } = rdsLab();
    const result = trace(lab.graph, fromApi(callerId, rds.endpoint ?? ''));
    expect(result.outcome).toMatchObject({ kind: 'reached', target: { type: 'service' } });
    expect(layers(result)).toContain('cloud-firewall');
    expect(layers(result)).not.toContain('host-firewall');
    expect(layers(result)).not.toContain('docker-publish');
    expect(result.hops.find((hop) => hop.title.includes('resolves to'))?.title).toMatch(
      /resolves to 10\.0\.11\.\d+ inside the VPC/,
    );
  });

  it('is blocked by its security group when only a group of another server is allowed', () => {
    const { lab, rds, callerId, api } = rdsLab();
    need(rds.cloudFirewall.inbound[0], 'rule').source = 'sg:other';
    expect(trace(lab.graph, fromApi(callerId, rds.endpoint ?? '')).outcome.kind).toBe('blocked');
    need(rds.cloudFirewall.inbound[0], 'rule').source = `sg:${api.name}`;
    expect(trace(lab.graph, fromApi(callerId, rds.endpoint ?? '')).outcome.kind).toBe('reached');
  });

  it('is unreachable from the internet even with a security group open to everyone', () => {
    const { lab, rds } = rdsLab();
    need(rds.cloudFirewall.inbound[0], 'rule').source = '0.0.0.0/0';
    const result = trace(lab.graph, fromInternet(`tcp://${rds.endpoint ?? ''}:5432`));
    expect(result.outcome.kind).toBe('blocked');
    expect(result.hops.at(-1)?.title).toContain('resolves to a private address');
    expect(result.hops.at(-1)?.detail).toContain('not publicly accessible');
  });

  it('publicly accessible in public subnets is reachable from the internet, through its security group', () => {
    const { lab, rds } = rdsLab();
    rds.publiclyAccessible = true;
    for (const iface of rds.interfaces) {
      const publicSubnet = need(
        lab.vpc.subnets.find(
          (subnet) =>
            subnet.route === 'internet-gateway' &&
            subnet.availabilityZone ===
              lab.vpc.subnets.find((candidate) => candidate.id === iface.subnetId)
                ?.availabilityZone,
        ),
        'public subnet',
      );
      iface.subnetId = publicSubnet.id;
      iface.ip = iface.ip.replace('10.0.11.', '10.0.1.').replace('10.0.12.', '10.0.2.');
    }
    const closed = trace(lab.graph, fromInternet(`tcp://${rds.endpoint ?? ''}:5432`));
    expect(closed.hops.at(-1)).toMatchObject({ layer: 'cloud-firewall', status: 'fail' });
    need(rds.cloudFirewall.inbound[0], 'rule').source = '0.0.0.0/0';
    const open = trace(lab.graph, fromInternet(`tcp://${rds.endpoint ?? ''}:5432`));
    expect(open.outcome).toMatchObject({ kind: 'reached' });
  });

  it('publicly accessible but in private subnets stays unreachable', () => {
    const { lab, rds } = rdsLab();
    rds.publiclyAccessible = true;
    need(rds.cloudFirewall.inbound[0], 'rule').source = '0.0.0.0/0';
    const result = trace(lab.graph, fromInternet(`tcp://${rds.endpoint ?? ''}:5432`));
    expect(result.hops.at(-1)?.detail).toContain(
      'none of its subnets routes to an internet gateway',
    );
  });

  it('the HOST variable of a database on RDS is the endpoint', async () => {
    const { lab, rds } = rdsLab();
    const { builtinVariables } = await import('../variables/builtins');
    const postgres = need(
      lab.graph.nodes.find((node) => node.name === 'postgres'),
      'postgres',
    );
    expect(builtinVariables(postgres, lab.graph)[0]?.value).toBe(rds.endpoint);
    expect(builtinVariables(postgres)[0]?.value).toBe('postgres');
  });
});

describe('egress', () => {
  function egressLab(
    subnet: string,
    options: { publicIp?: boolean } = {},
  ): { lab: Lab; request: TraceRequest } {
    const lab = new Lab();
    const host = lab.ec2('app-1', subnet, options);
    const api = app('api');
    deploy(lab.graph, api, host);
    return {
      lab,
      request: {
        source: { kind: 'service', nodeId: api.id },
        target: 'https://registry-1.docker.io',
      },
    };
  }

  it('a private subnet without a NAT gateway times out: docker pull hangs', () => {
    const { lab, request } = egressLab('private-a', { publicIp: false });
    for (const subnet of lab.vpc.subnets)
      if (subnet.name.startsWith('private')) subnet.route = 'nat-gateway';
    const result = trace(lab.graph, request);
    expect(result.outcome).toMatchObject({
      kind: 'blocked',
      symptom: 'Error: connect ETIMEDOUT registry-1.docker.io:443',
    });
    expect(result.hops.at(-1)?.title).toContain("routes to a NAT gateway that doesn't exist");
  });

  it('a private subnet with no route has no internet at all', () => {
    const { lab, request } = egressLab('private-a', { publicIp: false });
    const result = trace(lab.graph, request);
    expect(result.outcome.kind).toBe('blocked');
    expect(result.hops.at(-1)?.detail).toContain('docker pull');
  });

  it('goes out through a NAT gateway placed in a public subnet', () => {
    const { lab, request } = egressLab('private-a', { publicIp: false });
    for (const subnet of lab.vpc.subnets)
      if (subnet.name.startsWith('private')) subnet.route = 'nat-gateway';
    lab.vpc.natGatewaySubnetIds = [lab.subnet('public-a')];
    const result = trace(lab.graph, request);
    expect(result.outcome.kind).toBe('reached');
    expect(result.hops.at(-1)).toMatchObject({
      layer: 'routing',
      status: 'pass',
      title: 'app-1 goes out via the NAT gateway',
    });
  });

  it('a public instance goes out through the internet gateway with its public IP, and not without one', () => {
    const withIp = egressLab('public-a');
    expect(trace(withIp.lab.graph, withIp.request).hops.at(-1)?.title).toBe(
      'app-1 goes out via the internet gateway',
    );
    const without = egressLab('public-a', { publicIp: false });
    const result = trace(without.lab.graph, without.request);
    expect(result.outcome.kind).toBe('blocked');
    expect(result.hops.at(-1)?.title).toContain('no public IP');
  });

  it('a server outside AWS goes out through its public IP or the home router', () => {
    const graph = graphOf();
    const random = createCounterRandom();
    const hetzner = createHost('hetzner', graph, random);
    const home = createHost('home', graph, random);
    graph.hosts.push(hetzner, home);
    const callers = [hetzner, home].map((host) => {
      const node = app(`caller-${host.provider}`);
      deploy(graph, node, host);
      return node;
    });
    const titles = callers.map(
      (node) =>
        trace(graph, {
          source: { kind: 'service', nodeId: node.id },
          target: 'https://api.stripe.com',
        }).hops.at(-1)?.title,
    );
    expect(titles).toEqual([
      'hetzner goes out through its public IP 203.0.113.2',
      "homelab goes out through your router's NAT",
    ]);
  });

  it('a name without a zone is still NXDOMAIN for a client on the internet', () => {
    const { lab } = egressLab('public-a');
    expect(trace(lab.graph, fromInternet('https://api.stripe.com')).hops.at(-1)?.layer).toBe('dns');
  });
});
