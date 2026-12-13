import { createCounterRandom } from './counterRandom';
import { addEnvironment } from './environments/environments';
import { findNodeByName } from './environments/helpers';
import {
  createDnsZone,
  createHost,
  createKubernetesCluster,
  createLoadBalancer,
  createManagedDatabase,
  createNode,
  createPrivateNetwork,
} from './graph/factories';
import { connect } from './graph/operations';
import { DEFAULT_APP_PERFORMANCE, DEFAULT_RELEASE } from './model/defaults';
import { attachHost, placeService } from './graph/topology';
import type {
  AppNode,
  DatabaseEngine,
  DatabaseNode,
  Environment,
  EnvironmentId,
  Host,
  HostProvider,
  InfraGraph,
  KubernetesCluster,
  KubernetesServiceType,
  NetworkPolicy,
  InfraNode,
  PortPublish,
  PrivateNetwork,
  ProxyEngine,
  ProxyNode,
  Variable,
} from './model/types';
import type { AuditFinding, AuditRule } from './audit/types';
import { reachabilityMatrix } from './reachability/matrix';
import type { TraceRequest } from './reachability/types';
import type { Random } from './random';

export const PRODUCTION_ID = 'env-production';
export const STAGING_ID = 'env-staging';

export const PRODUCTION: Environment = {
  id: PRODUCTION_ID,
  name: 'production',
  tier: 'production',
};
export const STAGING: Environment = { id: STAGING_ID, name: 'staging', tier: 'staging' };

export function app(
  name: string,
  variables: Variable[] = [],
  id: string = name,
  environmentId: EnvironmentId = PRODUCTION_ID,
): AppNode {
  return {
    id,
    name,
    environmentId,
    kind: 'app',
    source: { type: 'image', image: 'node:22-alpine' },
    startCommand: null,
    replicas: 1,
    healthcheck: null,
    resources: { cpu: 0.5, memoryMb: 512 },
    performance: { ...DEFAULT_APP_PERFORMANCE },
    autoscaling: null,
    release: { ...DEFAULT_RELEASE },
    logging: null,
    variables,
    listen: [{ address: '0.0.0.0', port: 3000, protocol: 'http' }],
    placement: null,
  };
}

export const graphOf = (...nodes: InfraNode[]): InfraGraph => ({
  environments: [{ ...PRODUCTION }],
  nodes,
  hosts: [],
  networks: [],
  dnsZones: [],
  networkPolicies: [],
});

/** Like `graphOf`, but with a staging environment next to production. */
export const graphWithStaging = (...nodes: InfraNode[]): InfraGraph => ({
  ...graphOf(...nodes),
  environments: [{ ...PRODUCTION }, { ...STAGING }],
});

/** `node` moved into `environmentId` under a new id, so the same name can exist in two environments. */
export function inEnvironment<T extends InfraNode>(
  node: T,
  environmentId: EnvironmentId,
  id: string = `${environmentId}-${node.id}`,
): T {
  return { ...node, id, environmentId };
}

export const variable = (key: string, value: string, secret = false): Variable => ({
  key,
  value,
  secret,
});

/** A graph with one host per requested provider, created through the real factories. */
export function graphWithHosts(...providers: HostProvider[]): {
  graph: InfraGraph;
  hosts: Host[];
  random: Random;
} {
  const random = createCounterRandom();
  const graph = graphOf();
  const hosts = providers.map((provider) => {
    const host = createHost(provider, graph, random);
    graph.hosts.push(host);
    return host;
  });
  return { graph, hosts, random };
}

export function first<T>(items: readonly T[]): T {
  const item = items[0];
  if (item === undefined) throw new Error('expected a non-empty list');
  return item;
}

export function database(
  name: string,
  engine: DatabaseEngine = 'postgres',
  environmentId: EnvironmentId = PRODUCTION_ID,
): DatabaseNode {
  const node = createNode(
    { kind: 'database', engine },
    graphOf(),
    createCounterRandom(),
    environmentId,
  );
  if (node.kind !== 'database') throw new Error('expected a database');
  return { ...node, id: name, name };
}

export function proxy(
  name: string,
  routes: { host?: string; pathPrefix?: string; target: InfraNode; port?: number }[] = [],
  engine: ProxyEngine = 'caddy',
  environmentId: EnvironmentId = PRODUCTION_ID,
): ProxyNode {
  const node = createNode(
    { kind: 'proxy', engine },
    graphOf(),
    createCounterRandom(),
    environmentId,
  );
  if (node.kind !== 'proxy') throw new Error('expected a proxy');
  return {
    ...node,
    id: name,
    name,
    routes: routes.map((route, index) => ({
      id: `${name}-route-${String(index)}`,
      host: route.host ?? '',
      pathPrefix: route.pathPrefix ?? '/',
      targetId: route.target.id,
      targetPort: route.port ?? route.target.listen[0]?.port ?? 80,
    })),
  };
}

/** Adds `node` to the graph and places it on `host` with the given publications. */
export function deploy(
  graph: InfraGraph,
  node: InfraNode,
  host: Host,
  publish: PortPublish[] = [],
): void {
  if (!graph.nodes.includes(node)) graph.nodes.push(node);
  const result = placeService(graph, node.id, host.id);
  if (!result.ok) throw new Error(result.reason);
  if (node.placement) node.placement.publish = publish;
}

export const pub = (
  hostPort: number,
  containerPort: number = hostPort,
  hostAddress = '0.0.0.0',
): PortPublish => ({ hostAddress, hostPort, containerPort, protocol: 'tcp' });

export const fromInternet = (target: string): TraceRequest => ({
  source: { kind: 'internet' },
  target,
});

export const fromService = (node: InfraNode, target: string): TraceRequest => ({
  source: { kind: 'service', nodeId: node.id },
  target,
});

export function allowIn(
  host: Host,
  port: number,
  source = '0.0.0.0/0',
  layer: 'cloud' | 'ufw' = 'cloud',
): void {
  const firewall = layer === 'cloud' ? host.cloudFirewall : host.hostFirewall;
  firewall.inbound.push({
    id: `rule-${String(firewall.inbound.length)}`,
    ports: { from: port, to: port },
    protocol: 'tcp',
    source,
    description: 'test',
  });
}

export function findingsOf(rule: AuditRule, graph: InfraGraph): AuditFinding[] {
  return rule.check({ graph, matrix: reachabilityMatrix(graph) });
}

/**
 * Production with a Caddy proxy (`api.example.com` → api), an API wired to
 * Postgres, and all three on one Hetzner server, built with the real
 * factories so environment tests start from a realistic graph.
 */
export function productionStack(): {
  graph: InfraGraph;
  host: Host;
  caddy: ProxyNode;
  api: AppNode;
  postgres: DatabaseNode;
  random: Random;
} {
  const { graph, hosts, random } = graphWithHosts('hetzner');
  const host = first(hosts);
  const api = app('api', [variable('JWT_SECRET', 'jwt-production', true)]);
  const postgres = database('postgres');
  const caddy = proxy('caddy', [{ host: 'api.example.com', target: api }]);
  deploy(graph, caddy, host, [pub(80), pub(443)]);
  deploy(graph, api, host);
  deploy(graph, postgres, host);
  const result = connect(graph, api.id, postgres.id, random);
  if (!result.ok) throw new Error(result.reason);
  return { graph, host, caddy, api, postgres, random };
}

/** `productionStack` plus a staging copy made by `addEnvironment`; `at` finds a service by environment and name. */
export function productionAndStaging(
  placement: 'same-servers' | 'new-servers' | 'none',
): ReturnType<typeof productionStack> & {
  stagingId: EnvironmentId;
  at: (environmentId: EnvironmentId, name: string) => InfraNode;
} {
  const stack = productionStack();
  const result = addEnvironment(
    stack.graph,
    { name: 'staging', tier: 'staging', cloneFrom: PRODUCTION_ID, placement },
    stack.random,
  );
  if ('error' in result) throw new Error(result.error);
  const at = (environmentId: EnvironmentId, name: string): InfraNode => {
    const node = findNodeByName(stack.graph, environmentId, name);
    if (node === undefined) throw new Error(`${name} expected`);
    return node;
  };
  return { ...stack, stagingId: result.environmentId, at };
}

/** An AWS VPC (two public and two private subnets) built with the real factories, plus helpers to fill it. */
export class AwsLab {
  readonly random = createCounterRandom();
  readonly graph: InfraGraph = graphOf();
  readonly vpc: PrivateNetwork;

  constructor() {
    this.vpc = createPrivateNetwork('vpc', 'aws', this.graph, this.random);
    this.graph.networks.push(this.vpc);
  }

  subnet(name: string): string {
    const subnet = this.vpc.subnets.find((candidate) => candidate.name === name);
    if (subnet === undefined) throw new Error(`${name} expected`);
    return subnet.id;
  }

  ec2(name: string, subnet: string, options: { publicIp?: boolean } = {}): Host {
    const host = createHost('aws', this.graph, this.random);
    host.name = name;
    if (options.publicIp === false) host.publicIp = null;
    this.graph.hosts.push(host);
    const result = attachHost(this.graph, host.id, this.vpc.id, this.subnet(subnet));
    if (!result.ok) throw new Error(result.reason);
    return host;
  }

  /** An RDS instance in the private subnets, with its default security group. */
  rds(): Host {
    const rds = createManagedDatabase(this.graph, this.random);
    this.graph.hosts.push(rds);
    return rds;
  }

  /** An ALB with an HTTPS listener on 443 for app.example.com forwarding to `target`:3000. */
  alb(target: Host, certificate: string | null = 'app.example.com'): Host {
    const alb = createLoadBalancer(this.graph, this.random);
    alb.listeners.push({
      id: 'l443',
      port: 443,
      protocol: 'https',
      certificateDomain: certificate,
      redirectToHttps: false,
      targets: [{ hostId: target.id, port: 3000 }],
      healthCheckPath: '/health',
    });
    this.graph.hosts.push(alb);
    return alb;
  }

  cname(alb: Host): void {
    const zone = createDnsZone('route53', this.graph, this.random);
    zone.records.push({
      id: 'r',
      name: 'app',
      type: 'CNAME',
      value: alb.endpoint ?? '',
      ttl: 300,
      proxied: false,
    });
    this.graph.dnsZones.push(zone);
  }
}

/** A Kubernetes cluster (k3s on Hetzner by default) built with the real factories, with helpers to fill it. */
export class K8sLab {
  readonly random = createCounterRandom();
  readonly graph: InfraGraph = graphWithStaging();
  readonly cluster: Host;

  constructor(
    options: {
      distribution?: KubernetesCluster['distribution'];
      cni?: KubernetesCluster['cni'];
      ingressController?: KubernetesCluster['ingressController'];
      metricsServer?: boolean;
      certManager?: boolean;
    } = {},
  ) {
    this.cluster = createKubernetesCluster(options.distribution ?? 'k3s', this.graph, this.random);
    this.graph.hosts.push(this.cluster);
    const settings = this.settings;
    settings.cni = options.cni ?? 'calico';
    settings.ingressController = options.ingressController ?? null;
    settings.metricsServer = options.metricsServer ?? false;
    settings.certManager = options.certManager ?? true;
  }

  get settings(): KubernetesCluster {
    if (this.cluster.kubernetes === null) throw new Error('cluster settings expected');
    return this.cluster.kubernetes;
  }

  /** Places `node` on the cluster with the given Service type. */
  place<T extends InfraNode>(
    node: T,
    serviceType: KubernetesServiceType = 'ClusterIP',
    nodePort: number | null = null,
  ): T {
    deploy(this.graph, node, this.cluster);
    if (node.placement?.kubernetes == null) throw new Error('placement expected');
    node.placement.kubernetes = { serviceType, nodePort };
    return node;
  }

  /** Adds an A record `name` → `ip` in a fresh example.com zone (or the existing one). */
  dns(name: string, ip: string): void {
    let zone = this.graph.dnsZones[0];
    if (zone === undefined) {
      zone = createDnsZone('route53', this.graph, this.random);
      this.graph.dnsZones.push(zone);
    }
    zone.records.push({ id: `r-${name}`, name, type: 'A', value: ip, ttl: 300, proxied: false });
  }

  policy(
    environmentId: EnvironmentId,
    serviceName: string | null,
    rules: { from?: string[]; ingress?: boolean; ports?: number[] }[] = [],
  ): NetworkPolicy {
    const policy: NetworkPolicy = {
      id: `policy-${String(this.graph.networkPolicies.length)}`,
      environmentId,
      serviceName,
      ingress: rules.map((rule, index) => ({
        id: `rule-${String(index)}`,
        fromServices: rule.from ?? [],
        fromIngress: rule.ingress ?? false,
        ports: rule.ports ?? [],
      })),
    };
    this.graph.networkPolicies.push(policy);
    return policy;
  }
}
