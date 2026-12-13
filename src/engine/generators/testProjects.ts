import { createCounterRandom } from '../counterRandom';
import { addEnvironment } from '../environments/environments';
import { createDnsZone, createHost, createPrivateNetwork } from '../graph/factories';
import { connect } from '../graph/operations';
import { attachHost, placeService } from '../graph/topology';
import { defaultCloudflareSettings } from '../model/defaults';
import type { LabProject, LoadBalancing, OriginTls, ProxyEngine, ProxyNode } from '../model/types';
import {
  allowIn,
  app,
  AwsLab,
  database,
  deploy,
  first,
  graphWithHosts,
  K8sLab,
  proxy,
  PRODUCTION_ID,
  pub,
  STAGING_ID,
  variable,
} from '../testing';

const stamp = '2026-01-01T00:00:00.000Z';

function wrap(graph: LabProject['graph'], name: string): LabProject {
  return {
    schemaVersion: 7,
    id: `project-${name}`,
    name,
    createdAt: stamp,
    updatedAt: stamp,
    graph,
    layout: {},
  };
}

/** Web + API + Postgres behind a host-based proxy of the given engine, with ufw on and a DNS zone. */
export function proxyProject(engine: ProxyEngine): LabProject {
  const { graph, hosts, random } = graphWithHosts('hetzner');
  const host = first(hosts);
  const web = app('web');
  web.listen = [{ address: '0.0.0.0', port: 80, protocol: 'http' }];
  web.healthcheck = { path: '/health', intervalSec: 15 };
  const api = app('api', [
    variable('JWT_SECRET', 'it is a "secret" #1', true),
    variable('PRICE', 'costs $5'),
  ]);
  api.startCommand = 'node server.js';
  api.replicas = 2;
  const postgres = database('postgres');
  const edge = proxy(
    'edge',
    [
      { host: 'example.com', target: web, port: 80 },
      { host: 'example.com', pathPrefix: '/api', target: api, port: 3000 },
      { pathPrefix: '/', target: web, port: 80 },
    ],
    engine,
  );
  deploy(graph, edge, host, [pub(80), pub(443)]);
  deploy(graph, web, host);
  deploy(graph, api, host);
  deploy(graph, postgres, host);
  const wired = connect(graph, api.id, postgres.id, random);
  if (!wired.ok) throw new Error(wired.reason);
  host.hostFirewall = {
    enabled: true,
    inbound: [
      {
        id: 'r1',
        ports: { from: 22, to: 22 },
        protocol: 'tcp',
        source: '203.0.113.9/32',
        description: "Alice's SSH",
      },
      {
        id: 'r2',
        ports: { from: 80, to: 80 },
        protocol: 'tcp',
        source: '0.0.0.0/0',
        description: 'HTTP',
      },
      {
        id: 'r3',
        ports: { from: 8000, to: 8100 },
        protocol: 'udp',
        source: '10.0.0.0/8',
        description: 'Range',
      },
    ],
  };
  graph.dnsZones.push({
    id: 'zone-1',
    domain: 'example.com',
    provider: 'cloudflare',
    cloudflare: defaultCloudflareSettings(),
    records: [
      { id: 'dns-1', name: '@', type: 'A', value: host.publicIp ?? '', ttl: 300, proxied: true },
      { id: 'dns-2', name: 'www', type: 'CNAME', value: 'example.net', ttl: 300, proxied: false },
    ],
  });
  return wrap(graph, `proxy-${engine}`);
}

/** One postgres per backup destination, plus a redis whose engine gets no backup service. */
export function backupProject(): LabProject {
  const { graph, hosts } = graphWithHosts('hetzner');
  const host = first(hosts);
  const orders = database('orders');
  orders.volume = { sizeGb: 5 };
  orders.backup = { schedule: 'daily', destination: 'named-volume', retentionDays: 7 };
  const ledger = database('ledger');
  ledger.volume = { sizeGb: 2 };
  ledger.version = '16.4';
  ledger.backup = { schedule: 'hourly', destination: 'host-directory', retentionDays: 2 };
  const archive = database('archive');
  archive.volume = { sizeGb: 2 };
  archive.backup = { schedule: 'daily', destination: 'object-storage', retentionDays: 30 };
  const cache = database('cache', 'redis');
  cache.backup = { schedule: 'daily', destination: 'host-directory', retentionDays: 3 };
  for (const node of [orders, ledger, archive, cache]) deploy(graph, node, host);
  return wrap(graph, 'backups');
}

/** A two-member pool plus a replicated service behind a proxy of the given engine. */
export function poolProject(engine: ProxyEngine, loadBalancing: LoadBalancing): LabProject {
  const { graph, hosts } = graphWithHosts('hetzner');
  const host = first(hosts);
  const api = app('api');
  api.healthcheck = { path: '/health', intervalSec: 10 };
  const api2 = app('api-2');
  api2.healthcheck = { path: '/health', intervalSec: 10 };
  const admin = app('admin');
  admin.replicas = 3;
  const edge = proxy(
    'edge',
    [
      { host: 'example.com', target: api, port: 3000 },
      { host: 'example.com', target: api2, port: 3000 },
      { host: 'admin.example.com', target: admin, port: 3000 },
    ],
    engine,
  );
  edge.loadBalancing = loadBalancing;
  deploy(graph, edge, host, [pub(80), pub(443)]);
  deploy(graph, api, host);
  deploy(graph, api2, host);
  deploy(graph, admin, host);
  return wrap(graph, `pool-${engine}`);
}

/** Production and staging sharing one server, so both land in their own directory next to each other. */
export function twoEnvironmentsProject(): LabProject {
  const { graph, hosts, random } = graphWithHosts('hetzner');
  const host = first(hosts);
  const api = app('api', [variable('JWT_SECRET', 'jwt-production', true)]);
  const postgres = database('postgres');
  const edge = proxy('edge', [{ host: 'api.example.com', target: api }]);
  deploy(graph, edge, host, [pub(80), pub(443)]);
  deploy(graph, api, host);
  deploy(graph, postgres, host);
  const wired = connect(graph, api.id, postgres.id, random);
  if (!wired.ok) throw new Error(wired.reason);
  const added = addEnvironment(
    graph,
    { name: 'staging', tier: 'staging', cloneFrom: PRODUCTION_ID, placement: 'same-servers' },
    random,
  );
  if ('error' in added) throw new Error(added.error);
  return wrap(graph, 'two-environments');
}

/** One server per cloud provider, each with rules that exercise ranges, UDP and quoting. */
export function firewallProject(): LabProject {
  const { graph, hosts } = graphWithHosts('hetzner', 'aws', 'digitalocean', 'home');
  hosts.forEach((host) => {
    host.cloudFirewall.enabled = host.provider !== 'home';
    host.hostFirewall.enabled = true;
    allowIn(host, 443);
    allowIn(host, 22, '203.0.113.9/32', 'ufw');
    host.cloudFirewall.inbound.push({
      id: 'range',
      ports: { from: 8000, to: 8100 },
      protocol: 'udp',
      source: '10.0.0.0/8',
      description: "Alice's range",
    });
  });
  return wrap(graph, 'firewalls');
}

/** A proxy on one server, an API on another that is reachable on its public IP, and one that is not. */
export function crossServerProject(): { project: LabProject; edge: ProxyNode } {
  const { graph, hosts } = graphWithHosts('hetzner', 'hetzner');
  const [front, back] = [first(hosts), first(hosts.slice(1))];
  const reachable = app('reachable');
  const hidden = app('hidden');
  const edge = proxy('edge', [
    { host: 'a.example.com', target: reachable },
    { host: 'b.example.com', target: hidden },
  ]);
  deploy(graph, edge, front, [pub(80), pub(443)]);
  deploy(graph, reachable, back, [pub(3000)]);
  deploy(graph, hidden, back);
  return { project: wrap(graph, 'cross-server'), edge };
}

/** A proxied Cloudflare name served by a proxy that presents the given origin certificate. */
export function originTlsProject(engine: ProxyEngine, tls: OriginTls): LabProject {
  const { graph, hosts, random } = graphWithHosts('hetzner');
  const host = first(hosts);
  const web = app('web');
  const edge = proxy('edge', [{ host: 'app.example.com', target: web }], engine);
  edge.tls = tls;
  deploy(graph, edge, host, [pub(80), pub(443)]);
  deploy(graph, web, host);
  const zone = createDnsZone('cloudflare', graph, random);
  if (zone.cloudflare === null) throw new Error('settings expected');
  zone.cloudflare.sslMode = 'strict';
  zone.cloudflare.alwaysUseHttps = true;
  zone.cloudflare.wafRules.push({
    id: 'w1',
    description: 'Block admin',
    pathPrefix: '/admin',
    sourceCidr: '',
    action: 'block',
  });
  zone.cloudflare.cacheRules.push({
    id: 'c1',
    pathPrefix: '/static',
    edgeTtlSec: 3600,
    hitRatioPercent: 90,
  });
  zone.records.push({
    id: 'r1',
    name: 'app',
    type: 'A',
    value: host.publicIp ?? '',
    ttl: 1,
    proxied: true,
  });
  graph.dnsZones.push(zone);
  return wrap(graph, `origin-tls-${engine}-${tls}`);
}

/** Two apps behind cloudflared on a server with nothing published and a closed firewall. */
export function tunnelProject(): LabProject {
  const { graph, hosts, random } = graphWithHosts('hetzner');
  const host = first(hosts);
  host.cloudFirewall.enabled = true;
  allowIn(host, 22, '203.0.113.9/32');
  const web = app('web');
  const api = app('api');
  const connector = proxy(
    'cloudflared',
    [
      { host: 'app.example.com', target: web },
      { host: 'api.example.com', pathPrefix: '/v1', target: api, port: 3000 },
    ],
    'cloudflared',
  );
  deploy(graph, connector, host);
  deploy(graph, web, host);
  deploy(graph, api, host);
  const zone = createDnsZone('cloudflare', graph, random);
  for (const name of ['app', 'api']) {
    zone.records.push({
      id: `r-${name}`,
      name,
      type: 'CNAME',
      value: `${connector.id}.cfargotunnel.com`,
      ttl: 1,
      proxied: true,
    });
  }
  graph.dnsZones.push(zone);
  return wrap(graph, 'tunnel');
}

/** A VPC with a public ALB, an app in a private subnet behind a NAT gateway, and an RDS database. */
export function awsProject(): LabProject {
  const lab = new AwsLab();
  const appHost = lab.ec2('app-1', 'private-a', { publicIp: false });
  const api = app('api');
  deploy(lab.graph, api, appHost, [pub(3000)]);
  appHost.cloudFirewall.inbound = [
    {
      id: lab.random.id(),
      ports: { from: 3000, to: 3000 },
      protocol: 'tcp',
      source: 'sg:alb',
      description: 'App from the load balancer',
    },
  ];
  lab.vpc.natGatewaySubnetIds = [lab.subnet('public-a')];
  for (const subnet of lab.vpc.subnets) {
    if (subnet.name.startsWith('private')) subnet.route = 'nat-gateway';
  }
  const alb = lab.alb(appHost);
  lab.cname(alb);
  const rds = lab.rds();
  const postgres = database('postgres');
  lab.graph.nodes.push(postgres);
  const placed = placeService(lab.graph, postgres.id, rds.id);
  if (!placed.ok) throw new Error(placed.reason);
  const wired = connect(lab.graph, api.id, postgres.id, lab.random);
  if (!wired.ok) throw new Error(wired.reason);
  return wrap(lab.graph, 'aws');
}

/** An API with a probe and an HPA, Postgres on a volume and an Ingress, in two namespaces. */
export function kubernetesProject(): LabProject {
  const lab = new K8sLab({ ingressController: 'ingress-nginx', metricsServer: true });
  const api = app('api', [
    variable('JWT_SECRET', 'jwt-production', true),
    variable('LOG_LEVEL', 'info'),
  ]);
  api.healthcheck = {
    path: '/health',
    intervalSec: 10,
  };
  api.replicas = 2;
  api.autoscaling = { min: 2, max: 6, targetCpuPercent: 70 };
  const postgres = database('postgres');
  postgres.volume = { sizeGb: 10 };
  const edge = proxy('edge', [{ host: 'api.example.com', target: api }], 'ingress');
  edge.tls = 'auto';
  lab.place(api);
  lab.place(postgres);
  lab.place(edge);
  const wired = connect(lab.graph, api.id, postgres.id, lab.random);
  if (!wired.ok) throw new Error(wired.reason);
  lab.policy(PRODUCTION_ID, null);
  lab.policy(PRODUCTION_ID, 'postgres', [{ from: ['api'], ports: [5432] }]);
  lab.policy(PRODUCTION_ID, 'api', [{ ingress: true, ports: [3000] }]);
  const stagingApi = app(
    'api-staging',
    [variable('LOG_LEVEL', 'debug')],
    'api-staging',
    STAGING_ID,
  );
  stagingApi.name = 'api';
  stagingApi.source = { type: 'image', image: 'node:22-alpine-staging' };
  lab.place(stagingApi);
  const stagingDb = database('postgres', 'postgres', STAGING_ID);
  stagingDb.id = 'postgres-staging';
  lab.place(stagingDb);
  const stagingEdge = proxy(
    'edge',
    [{ host: 'api.staging.example.com', target: stagingApi }],
    'ingress',
    STAGING_ID,
  );
  stagingEdge.id = 'edge-staging';
  lab.place(stagingEdge);
  const stagingWired = connect(lab.graph, stagingApi.id, stagingDb.id, lab.random);
  if (!stagingWired.ok) throw new Error(stagingWired.reason);
  return wrap(lab.graph, 'kubernetes');
}

/** Two Hetzner servers in a private network, one with a cloud firewall, and a Hetzner DNS zone with awkward values. */
export function hetznerTerraformProject(): LabProject {
  const { graph, hosts, random } = graphWithHosts('hetzner', 'hetzner');
  const [web, worker] = [first(hosts), first(hosts.slice(1))];
  const network = createPrivateNetwork('vpc', 'hetzner', graph, random);
  graph.networks.push(network);
  for (const host of hosts) {
    const attached = attachHost(graph, host.id, network.id);
    if (!attached.ok) throw new Error(attached.reason);
  }
  worker.size = { cpu: 32, memoryMb: 65536 };
  worker.region = 'ash';
  web.cloudFirewall.enabled = true;
  allowIn(web, 443);
  allowIn(web, 22, '203.0.113.9/32');
  web.cloudFirewall.inbound.push({
    id: 'range',
    ports: { from: 8000, to: 8100 },
    protocol: 'udp',
    source: '10.0.0.0/8',
    description: 'Range "quoted" ${x}',
  });
  graph.dnsZones.push({
    id: 'zone-1',
    domain: 'example.com',
    provider: 'hetzner-dns',
    cloudflare: null,
    records: [
      { id: 'a', name: '@', type: 'A', value: web.publicIp ?? '', ttl: 300, proxied: false },
      { id: 'b', name: 'www', type: 'CNAME', value: 'example.net', ttl: 300, proxied: false },
      { id: 'c', name: '@', type: 'TXT', value: 'v=spf1 -all', ttl: 300, proxied: false },
    ],
  });
  return wrap(graph, 'terraform-hetzner');
}

/** Droplets in a VPC with a firewall, a second node pool on the managed cluster, and a Route 53 zone. */
export function digitalOceanTerraformProject(): LabProject {
  const lab = new K8sLab({ distribution: 'doks' });
  const { graph, random } = lab;
  const droplet = createHost('digitalocean', graph, random);
  graph.hosts.push(droplet);
  const vpc = createPrivateNetwork('vpc', 'digitalocean', graph, random);
  graph.networks.push(vpc);
  const attached = attachHost(graph, droplet.id, vpc.id);
  if (!attached.ok) throw new Error(attached.reason);
  droplet.cloudFirewall.enabled = true;
  allowIn(droplet, 443);
  const cluster = first(graph.hosts.filter((host) => host.kind === 'kubernetes-cluster'));
  cluster.kubernetes?.nodePools.push({
    id: 'pool-2',
    name: 'batch',
    count: 1,
    size: { cpu: 4, memoryMb: 8192 },
  });
  graph.dnsZones.push({
    id: 'zone-1',
    domain: 'example.org',
    provider: 'route53',
    cloudflare: null,
    records: [
      { id: 'a', name: '@', type: 'A', value: droplet.publicIp ?? '', ttl: 60, proxied: false },
      {
        id: 'b',
        name: '*.preview',
        type: 'A',
        value: droplet.publicIp ?? '',
        ttl: 60,
        proxied: false,
      },
    ],
  });
  return wrap(graph, 'terraform-digitalocean');
}

/** Everything AWS adds on top of `awsProject`: a redirect, an HTTPS listener without a certificate domain, MySQL, a server outside the VPC. */
export function awsTerraformProject(): LabProject {
  const project = awsProject();
  const { graph } = project;
  const alb = first(graph.hosts.filter((host) => host.kind === 'load-balancer'));
  const outside = createHost('aws', graph, createCounterRandom());
  outside.id = 'bastion-host';
  outside.name = 'bastion';
  outside.size = { cpu: 2, memoryMb: 1024 };
  graph.hosts.push(outside);
  alb.listeners.push(
    {
      id: 'l80',
      port: 80,
      protocol: 'http',
      certificateDomain: null,
      redirectToHttps: true,
      targets: [],
      healthCheckPath: '/',
    },
    {
      id: 'l8443',
      port: 8443,
      protocol: 'https',
      certificateDomain: null,
      redirectToHttps: false,
      targets: [{ hostId: outside.id, port: 8080 }],
      healthCheckPath: '/',
    },
    {
      id: 'l9000',
      port: 9000,
      protocol: 'http',
      certificateDomain: null,
      redirectToHttps: false,
      targets: [],
      healthCheckPath: '/',
    },
  );
  for (const node of graph.nodes) {
    if (node.kind === 'database') node.engine = 'mysql';
  }
  return { ...project, name: 'terraform-aws' };
}

/** An EKS cluster in a project without any VPC: the subnets have to come from a variable. */
export function eksTerraformProject(): LabProject {
  const lab = new K8sLab({ distribution: 'eks' });
  return wrap(lab.graph, 'terraform-eks');
}
