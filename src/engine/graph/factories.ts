import type {
  AlbListener,
  AppNode,
  DatabaseEngine,
  DatabaseNode,
  DnsProvider,
  DnsZone,
  DockerNetwork,
  EnvironmentId,
  Host,
  HostProvider,
  InfraGraph,
  InfraNode,
  KubernetesCluster,
  LabProject,
  NetworkPolicy,
  NetworkPolicyRule,
  NetworkInterface,
  Subnet,
  ProxyEngine,
  PrivateNetwork,
  ProxyNode,
  Variable,
} from '../model/types';
import {
  DEFAULT_APP_PERFORMANCE,
  DEFAULT_DISK_GB,
  DEFAULT_DATABASE_PERFORMANCE,
  DEFAULT_ORIGIN_TLS,
  defaultCloudflareSettings,
  DEFAULT_LOAD_BALANCING,
  DEFAULT_RELEASE,
  defaultKubernetesCluster,
} from '../model/defaults';
import { uniqueName } from '../model/names';
import { cidrsOverlap, nextFreeIp } from '../net/ipv4';
import { HOST_PROVIDERS } from '../providers';
import type { Random } from '../random';

export type NewNodeSpec =
  | { kind: 'app' }
  | { kind: 'database'; engine: DatabaseEngine }
  | { kind: 'proxy'; engine: ProxyEngine };

export const CONNECTION_VARIABLE: Record<DatabaseEngine, string> = {
  postgres: 'DATABASE_URL',
  mysql: 'DATABASE_URL',
  redis: 'REDIS_URL',
  mongo: 'MONGO_URL',
};

const plain = (key: string, value: string): Variable => ({ key, value, secret: false });
const secretVar = (key: string, value: string): Variable => ({ key, value, secret: true });

interface DatabaseDefaults {
  version: string;
  port: number;
  volumeGb: number;
  variables: (random: Random) => Variable[];
}

const DATABASE_DEFAULTS: Record<DatabaseEngine, DatabaseDefaults> = {
  postgres: {
    version: '17',
    port: 5432,
    volumeGb: 10,
    variables: (random) => [
      plain('POSTGRES_USER', 'app'),
      secretVar('POSTGRES_PASSWORD', random.secret(24)),
      plain('POSTGRES_DB', 'app'),
      plain(
        'DATABASE_URL',
        'postgresql://${{POSTGRES_USER}}:${{POSTGRES_PASSWORD}}@${{HOST}}:${{PORT}}/${{POSTGRES_DB}}',
      ),
    ],
  },
  mysql: {
    version: '8.4',
    port: 3306,
    volumeGb: 10,
    variables: (random) => [
      plain('MYSQL_USER', 'app'),
      secretVar('MYSQL_PASSWORD', random.secret(24)),
      secretVar('MYSQL_ROOT_PASSWORD', random.secret(24)),
      plain('MYSQL_DATABASE', 'app'),
      plain(
        'DATABASE_URL',
        'mysql://${{MYSQL_USER}}:${{MYSQL_PASSWORD}}@${{HOST}}:${{PORT}}/${{MYSQL_DATABASE}}',
      ),
    ],
  },
  redis: {
    version: '8',
    port: 6379,
    volumeGb: 1,
    variables: (random) => [
      secretVar('REDIS_PASSWORD', random.secret(24)),
      plain('REDIS_URL', 'redis://default:${{REDIS_PASSWORD}}@${{HOST}}:${{PORT}}'),
    ],
  },
  mongo: {
    version: '8',
    port: 27017,
    volumeGb: 10,
    variables: (random) => [
      plain('MONGO_INITDB_ROOT_USERNAME', 'root'),
      secretVar('MONGO_INITDB_ROOT_PASSWORD', random.secret(24)),
      plain(
        'MONGO_URL',
        'mongodb://${{MONGO_INITDB_ROOT_USERNAME}}:${{MONGO_INITDB_ROOT_PASSWORD}}@${{HOST}}:${{PORT}}',
      ),
    ],
  },
};

export function createNode(
  spec: NewNodeSpec,
  graph: InfraGraph,
  random: Random,
  environmentId: EnvironmentId,
): InfraNode {
  const taken = graph.nodes
    .filter((node) => node.environmentId === environmentId)
    .map((node) => node.name);
  const id = random.id();

  switch (spec.kind) {
    case 'app': {
      const node: AppNode = {
        id,
        name: uniqueName('app', taken),
        kind: 'app',
        environmentId,
        source: { type: 'image', image: 'node:22-alpine' },
        startCommand: null,
        replicas: 1,
        healthcheck: null,
        resources: { cpu: 0.5, memoryMb: 512 },
        performance: { ...DEFAULT_APP_PERFORMANCE },
        autoscaling: null,
        release: { ...DEFAULT_RELEASE },
        logging: null,
        variables: [plain('NODE_ENV', 'production')],
        listen: [{ address: '0.0.0.0', port: 3000, protocol: 'http' }],
        placement: null,
      };
      return node;
    }
    case 'database': {
      const defaults = DATABASE_DEFAULTS[spec.engine];
      const node: DatabaseNode = {
        id,
        name: uniqueName(spec.engine, taken),
        kind: 'database',
        environmentId,
        engine: spec.engine,
        version: defaults.version,
        volume: { sizeGb: defaults.volumeGb },
        performance: { ...DEFAULT_DATABASE_PERFORMANCE[spec.engine] },
        backup: null,
        variables: defaults.variables(random),
        listen: [{ address: '0.0.0.0', port: defaults.port, protocol: 'tcp' }],
        placement: null,
      };
      return node;
    }
    case 'proxy': {
      const node: ProxyNode = {
        id,
        name: uniqueName(spec.engine, taken),
        kind: 'proxy',
        environmentId,
        engine: spec.engine,
        routes: [],
        loadBalancing: { ...DEFAULT_LOAD_BALANCING },
        tls: DEFAULT_ORIGIN_TLS[spec.engine],
        variables: [],
        listen:
          spec.engine === 'cloudflared' || spec.engine === 'ingress'
            ? []
            : [
                { address: '0.0.0.0', port: 80, protocol: 'http' },
                { address: '0.0.0.0', port: 443, protocol: 'http' },
              ],
        placement: null,
      };
      return node;
    }
  }
}

export function createEmptyProject(name: string, random: Random, now: Date): LabProject {
  const timestamp = now.toISOString();
  return {
    schemaVersion: 7,
    id: random.id(),
    name,
    createdAt: timestamp,
    updatedAt: timestamp,
    graph: {
      environments: [{ id: random.id(), name: 'production', tier: 'production' }],
      nodes: [],
      hosts: [],
      networks: [],
      dnsZones: [],
      networkPolicies: [],
    },
    layout: {},
  };
}

const PUBLIC_IP_RANGES = ['203.0.113.0/24', '198.51.100.0/24'] as const;

const HOST_NAME_BASE: Record<HostProvider, string> = {
  aws: 'ec2',
  hetzner: 'hetzner',
  digitalocean: 'droplet',
  home: 'homelab',
};

/** Documentation ranges only (RFC 5737), so a lab address never belongs to a real machine. */
export function nextPublicIp(graph: InfraGraph): string | null {
  const taken = graph.hosts.flatMap((host) => (host.publicIp === null ? [] : [host.publicIp]));
  for (const range of PUBLIC_IP_RANGES) {
    const ip = nextFreeIp(range, taken);
    if (ip !== null) return ip;
  }
  return null;
}

export function createHost(provider: HostProvider, graph: InfraGraph, random: Random): Host {
  const info = HOST_PROVIDERS[provider];
  const id = random.id();
  const awsLaunchWizardRule = {
    id: random.id(),
    ports: { from: 22, to: 22 },
    protocol: 'tcp' as const,
    source: '0.0.0.0/0',
    description: 'SSH (launch wizard default)',
  };
  return {
    id,
    name: uniqueName(
      HOST_NAME_BASE[provider],
      graph.hosts.map((host) => host.name),
    ),
    kind: 'server',
    provider,
    region: info.regions[0]?.code ?? provider,
    size: { cpu: 2, memoryMb: 4096 },
    diskGb: DEFAULT_DISK_GB,
    publicIp: provider === 'home' ? null : nextPublicIp(graph),
    interfaces: [],
    cloudFirewall:
      provider === 'aws'
        ? { enabled: true, inbound: [awsLaunchWizardRule] }
        : { enabled: false, inbound: [] },
    hostFirewall: { enabled: false, inbound: [] },
    dockerNetworks: [{ id: random.id(), name: 'default', cidr: '172.18.0.0/16' }],
    endpoint: null,
    publiclyAccessible: false,
    listeners: [],
    kubernetes: null,
  };
}

const AWS_REGION = HOST_PROVIDERS.aws.regions[0]?.code ?? 'eu-central-1';

/** Two public and two private /24 subnets in two zones, the layout of the console's "VPC and more" wizard. */
function defaultSubnets(vpcCidr: string, random: Random): Subnet[] {
  const [first = '10', second = '0'] = vpcCidr.split('.');
  const subnet = (name: string, third: number, zone: string, route: Subnet['route']): Subnet => ({
    id: random.id(),
    name,
    cidr: `${first}.${second}.${String(third)}.0/24`,
    availabilityZone: `${AWS_REGION}${zone}`,
    route,
  });
  return [
    subnet('public-a', 1, 'a', 'internet-gateway'),
    subnet('public-b', 2, 'b', 'internet-gateway'),
    subnet('private-a', 11, 'a', 'none'),
    subnet('private-b', 12, 'b', 'none'),
  ];
}

export function createPrivateNetwork(
  kind: 'vpc' | 'wireguard',
  provider: HostProvider | null,
  graph: InfraGraph,
  random: Random,
): PrivateNetwork {
  const existing = graph.networks.map((network) => network.cidr);
  const names = graph.networks.map((network) => network.name);
  const firstFree = (candidate: (n: number) => string, count: number): string => {
    for (let n = 0; n < count; n += 1) {
      const cidr = candidate(n);
      if (!existing.some((other) => cidrsOverlap(cidr, other))) return cidr;
    }
    throw new Error('No free private network range is left in this project.');
  };

  if (kind === 'vpc') {
    if (provider === null || HOST_PROVIDERS[provider].vpcLabel === null) {
      throw new Error('A VPC needs a provider that has private networks of its own.');
    }
    const cidr = firstFree((n) => `10.${String(n)}.0.0/16`, 256);
    const aws = provider === 'aws';
    return {
      id: random.id(),
      name: uniqueName('vpc', names),
      kind,
      provider,
      cidr,
      subnets: aws ? defaultSubnets(cidr, random) : [],
      internetGateway: aws,
      natGatewaySubnetIds: [],
    };
  }
  return {
    id: random.id(),
    name: uniqueName('wg', names),
    kind,
    provider: null,
    cidr: firstFree((n) => `10.${String(100 + n)}.0.0/24`, 156),
    subnets: [],
    internetGateway: false,
    natGatewaySubnetIds: [],
  };
}

const ZONE_TLDS = ['com', 'net', 'org'] as const;

export function createDnsZone(provider: DnsProvider, graph: InfraGraph, random: Random): DnsZone {
  const taken = graph.dnsZones.map((zone) => zone.domain);
  for (let round = 1; ; round += 1) {
    const base = round === 1 ? 'example' : `example-${String(round)}`;
    for (const tld of ZONE_TLDS) {
      const domain = `${base}.${tld}`;
      if (!taken.includes(domain)) {
        return {
          id: random.id(),
          domain,
          provider,
          cloudflare: provider === 'cloudflare' ? defaultCloudflareSettings() : null,
          records: [],
        };
      }
    }
  }
}

export function createDockerNetwork(host: Host, random: Random): DockerNetwork {
  const cidrs = host.dockerNetworks.map((network) => network.cidr);
  for (let n = 0; n < 238; n += 1) {
    const cidr = `172.${String(18 + n)}.0.0/16`;
    if (!cidrs.some((other) => cidrsOverlap(cidr, other))) {
      return {
        id: random.id(),
        name: uniqueName(
          'net',
          host.dockerNetworks.map((network) => network.name),
        ),
        cidr,
      };
    }
  }
  throw new Error('No free Docker network range is left on this server.');
}

const slug = (random: Random): string =>
  random
    .id()
    .replaceAll(/[^a-z0-9]/gi, '')
    .toLowerCase()
    .slice(0, 12);

/** One interface per subnet of `network` picked by `pick`, with the first free address of each. */
function subnetInterfaces(
  graph: InfraGraph,
  network: PrivateNetwork,
  pick: (subnet: Subnet) => boolean,
): NetworkInterface[] {
  const taken = graph.hosts.flatMap((host) =>
    host.interfaces.filter((iface) => iface.networkId === network.id).map((iface) => iface.ip),
  );
  const chosen: Subnet[] = [];
  for (const subnet of network.subnets.filter(pick)) {
    if (!chosen.some((other) => other.availabilityZone === subnet.availabilityZone)) {
      chosen.push(subnet);
    }
  }
  return chosen.flatMap((subnet) => {
    const ip = nextFreeIp(subnet.cidr, taken);
    if (ip === null) return [];
    taken.push(ip);
    return [{ networkId: network.id, ip, subnetId: subnet.id }];
  });
}

function awsVpcWithSubnets(graph: InfraGraph, noun: string): PrivateNetwork {
  const vpc = graph.networks.find(
    (network) => network.kind === 'vpc' && network.provider === 'aws' && network.subnets.length > 0,
  );
  if (vpc === undefined) throw new Error(`${noun} needs an AWS VPC with subnets. Add one first.`);
  return vpc;
}

const regionOf = (subnet: Subnet | undefined): string =>
  subnet === undefined ? AWS_REGION : subnet.availabilityZone.slice(0, -1);

/** An RDS instance in the private subnets (or, without private ones, in any subnets) of the first AWS VPC. */
export function createManagedDatabase(graph: InfraGraph, random: Random): Host {
  const vpc = awsVpcWithSubnets(graph, 'An RDS database');
  const isPrivate = (subnet: Subnet): boolean => subnet.route !== 'internet-gateway';
  const privateSubnets = vpc.subnets.filter(isPrivate);
  const interfaces = subnetInterfaces(
    graph,
    vpc,
    privateSubnets.length > 0 ? isPrivate : () => true,
  );
  const name = uniqueName(
    'rds',
    graph.hosts.map((host) => host.name),
  );
  const region = regionOf(vpc.subnets[0]);
  return {
    id: random.id(),
    name,
    kind: 'managed-database',
    provider: 'aws',
    region,
    size: { cpu: 2, memoryMb: 4096 },
    diskGb: DEFAULT_DISK_GB,
    publicIp: null,
    interfaces,
    cloudFirewall: {
      enabled: true,
      inbound: [
        {
          id: random.id(),
          ports: { from: 5432, to: 5432 },
          protocol: 'tcp',
          source: vpc.cidr,
          description: 'Database from inside the VPC',
        },
      ],
    },
    hostFirewall: { enabled: false, inbound: [] },
    dockerNetworks: [],
    endpoint: `${name}.${slug(random)}.${region}.rds.amazonaws.com`,
    publiclyAccessible: false,
    listeners: [],
    kubernetes: null,
  };
}

export function createAlbListener(random: Random): AlbListener {
  return {
    id: random.id(),
    port: 80,
    protocol: 'http',
    certificateDomain: null,
    redirectToHttps: false,
    targets: [],
    healthCheckPath: '/',
  };
}

/** An internet-facing ALB in the public subnets of the first AWS VPC, with a security group open on 80 and 443. */
export function createLoadBalancer(graph: InfraGraph, random: Random): Host {
  const vpc = awsVpcWithSubnets(graph, 'An Application Load Balancer');
  const isPublic = (subnet: Subnet): boolean => subnet.route === 'internet-gateway';
  const publicSubnets = vpc.subnets.filter(isPublic);
  const interfaces = subnetInterfaces(graph, vpc, publicSubnets.length > 0 ? isPublic : () => true);
  const name = uniqueName(
    'alb',
    graph.hosts.map((host) => host.name),
  );
  const region = regionOf(vpc.subnets[0]);
  const anyone = (port: number, description: string): Host['cloudFirewall']['inbound'][number] => ({
    id: random.id(),
    ports: { from: port, to: port },
    protocol: 'tcp',
    source: '0.0.0.0/0',
    description,
  });
  return {
    id: random.id(),
    name,
    kind: 'load-balancer',
    provider: 'aws',
    region,
    size: { cpu: 2, memoryMb: 4096 },
    diskGb: DEFAULT_DISK_GB,
    publicIp: null,
    interfaces,
    cloudFirewall: { enabled: true, inbound: [anyone(80, 'HTTP'), anyone(443, 'HTTPS')] },
    hostFirewall: { enabled: false, inbound: [] },
    dockerNetworks: [],
    endpoint: `${name}-${slug(random)}.${region}.elb.amazonaws.com`,
    publiclyAccessible: false,
    listeners: [],
    kubernetes: null,
  };
}

const CLUSTER_DISTRIBUTION: Record<
  KubernetesCluster['distribution'],
  { provider: HostProvider; name: string }
> = {
  eks: { provider: 'aws', name: 'eks' },
  gke: { provider: 'aws', name: 'gke' },
  aks: { provider: 'aws', name: 'aks' },
  k3s: { provider: 'hetzner', name: 'k3s' },
  doks: { provider: 'digitalocean', name: 'doks' },
};

/**
 * A managed or self-hosted cluster. Its `publicIp` is the address of the ingress controller's
 * load balancer; node addresses and `LoadBalancer` service IPs are derived (`kubernetesAddresses`).
 */
export function createKubernetesCluster(
  distribution: KubernetesCluster['distribution'],
  graph: InfraGraph,
  random: Random,
): Host {
  const { provider, name } = CLUSTER_DISTRIBUTION[distribution];
  const info = HOST_PROVIDERS[provider];
  return {
    id: random.id(),
    name: uniqueName(
      name,
      graph.hosts.map((host) => host.name),
    ),
    kind: 'kubernetes-cluster',
    provider,
    region: info.regions[0]?.code ?? provider,
    size: { cpu: 2, memoryMb: 4096 },
    diskGb: DEFAULT_DISK_GB,
    publicIp: nextPublicIp(graph),
    interfaces: [],
    cloudFirewall: { enabled: false, inbound: [] },
    hostFirewall: { enabled: false, inbound: [] },
    dockerNetworks: [],
    endpoint: null,
    publiclyAccessible: false,
    listeners: [],
    kubernetes: { ...defaultKubernetesCluster(random.id()), distribution },
  };
}

export function createNetworkPolicyRule(random: Random): NetworkPolicyRule {
  return { id: random.id(), fromServices: [], fromIngress: false, ports: [] };
}

/** A namespace-wide policy without rules: the "default deny" that every guide starts with. */
export function createNetworkPolicy(
  environmentId: EnvironmentId,
  serviceName: string | null,
  random: Random,
): NetworkPolicy {
  return { id: random.id(), environmentId, serviceName, ingress: [] };
}
