export type NodeId = string;

/**
 * Lower-case DNS label. Service names are unique within their environment, so
 * `api` exists once in production and once in staging; host and network names
 * are unique within the project. A service name doubles as the hostname other
 * containers use on a Docker network and as the prefix in variable references,
 * so renaming a service must rewrite every `${{old.KEY}}` in its environment.
 */
export type NodeName = string;

export type ListenAddress = '0.0.0.0' | '127.0.0.1' | '::';

export type PortProtocol = 'http' | 'tcp';

export interface ListenSpec {
  address: ListenAddress;
  port: number;
  protocol: PortProtocol;
}

/**
 * `value` may contain references: `${{KEY}}` points at the same node,
 * `${{node-name.KEY}}` at another node. References are what draws the
 * dependency edges on the canvas; edges are never stored separately.
 */
export interface Variable {
  key: string;
  value: string;
  secret: boolean;
}

export type EnvironmentId = string;

export type EnvironmentTier = 'production' | 'staging' | 'development';

/**
 * Environments split workloads only. Servers, private networks and DNS zones
 * are physical and shared by every environment, so staging placed on the
 * production server really competes with it for ports and Docker networks.
 */
export interface Environment {
  id: EnvironmentId;
  name: NodeName;
  tier: EnvironmentTier;
}

interface NodeBase {
  id: NodeId;
  name: NodeName;
  /** References and Docker-name lookups prefer this environment's services. */
  environmentId: EnvironmentId;
  variables: Variable[];
  listen: ListenSpec[];
  /** `null` means the service is designed but not deployed anywhere yet. */
  placement: Placement | null;
}

export type AppSource =
  { type: 'image'; image: string } | { type: 'repo'; repo: string; dockerfile: string };

export interface Healthcheck {
  path: string;
  intervalSec: number;
}

export interface Resources {
  cpu: number;
  memoryMb: number;
}

export interface AppPerformance {
  /** CPU time one request costs; one vCPU serves `1000 / cpuMsPerRequest` requests per second. */
  cpuMsPerRequest: number;
  dbQueriesPerRequest: number;
  /** Connections each instance keeps open to its database, so `instances × dbPoolSize` must fit the database. */
  dbPoolSize: number;
  /** Memory one instance reaches at its busiest; above `resources.memoryMb` the kernel kills it. */
  peakMemoryMb: number;
  logMbPerDay: number;
}

/** Docker json-file rotation: the log never grows beyond `maxSizeMb × maxFiles`. */
export interface LogRotation {
  maxSizeMb: number;
  maxFiles: number;
}

/** Simulated only: compose has no autoscaler; an orchestrator (Kubernetes HPA, ECS) does this. */
export interface Autoscaling {
  min: number;
  max: number;
  targetCpuPercent: number;
}

export type DeployStrategy = 'recreate' | 'rolling' | 'blue-green' | 'canary';

/** `breaking` changes the schema under the running version; `expand-contract` splits it so both versions work. */
export type MigrationStyle = 'none' | 'breaking' | 'expand-contract';

export interface ReleasePlan {
  /** `recreate` is what `docker compose up -d` does. */
  strategy: DeployStrategy;
  migration: MigrationStyle;
}

export interface AppNode extends NodeBase {
  kind: 'app';
  source: AppSource;
  startCommand: string | null;
  replicas: number;
  healthcheck: Healthcheck | null;
  resources: Resources;
  performance: AppPerformance;
  autoscaling: Autoscaling | null;
  release: ReleasePlan;
  /** `null` is Docker's default: json-file without rotation, so the log grows forever. */
  logging: LogRotation | null;
}

export type DatabaseEngine = 'postgres' | 'mysql' | 'redis' | 'mongo';

export interface DatabaseNode extends NodeBase {
  kind: 'database';
  engine: DatabaseEngine;
  version: string;
  /** `null` means data lives in the container and dies with it. */
  volume: { sizeGb: number } | null;
  performance: DatabasePerformance;
  backup: DatabaseBackup | null;
}

export interface DatabaseBackup {
  schedule: 'hourly' | 'daily';
  /** Where dumps land: a named volume dies with `docker compose down -v`, a host directory dies with the server. */
  destination: 'named-volume' | 'host-directory' | 'object-storage';
  retentionDays: number;
}

export interface DatabasePerformance {
  queryMs: number;
  maxConnections: number;
}

/** `cloudflared` is a Cloudflare Tunnel connector: it dials out to Cloudflare, so its routes need no published port. */
/** `ingress` is a Kubernetes Ingress resource: it only works when its cluster runs an ingress controller. */
export type ProxyEngine = 'caddy' | 'nginx' | 'traefik' | 'cloudflared' | 'ingress';

/**
 * What a proxy presents on 443. `auto`: a publicly trusted certificate it
 * obtains itself (ACME); `internal`: self-signed; `origin-ca`: a Cloudflare
 * Origin CA certificate, trusted only by Cloudflare's edge.
 */
export type OriginTls = 'auto' | 'internal' | 'origin-ca' | 'off';

export interface ProxyRoute {
  id: string;
  /** Empty string matches any Host header. */
  host: string;
  pathPrefix: string;
  targetId: NodeId;
  targetPort: number;
}

export type LoadBalancingPolicy = 'round-robin' | 'least-connections' | 'ip-hash';

/**
 * `passive` takes an upstream out after failed requests; `active` probes the
 * target's healthcheck path. With `none` the proxy keeps sending requests to
 * a dead upstream: Docker's own healthcheck only labels a container.
 */
export type ProxyHealthChecks = 'none' | 'passive' | 'active';

export interface LoadBalancing {
  policy: LoadBalancingPolicy;
  healthChecks: ProxyHealthChecks;
}

export interface ProxyNode extends NodeBase {
  kind: 'proxy';
  engine: ProxyEngine;
  /** Routes with the same `host` and `pathPrefix` form one load-balanced pool. */
  routes: ProxyRoute[];
  loadBalancing: LoadBalancing;
  tls: OriginTls;
}

export type InfraNode = AppNode | DatabaseNode | ProxyNode;

export type NodeKind = InfraNode['kind'];

export interface Position {
  x: number;
  y: number;
}

export type HostId = string;

export type HostProvider = 'aws' | 'hetzner' | 'digitalocean' | 'home';

export type DnsProvider = 'cloudflare' | 'route53' | 'hetzner-dns';

export type TransportProtocol = 'tcp' | 'udp';

/** Equivalent of `docker run -p <hostAddress>:<hostPort>:<containerPort>/<protocol>`. */
export interface PortPublish {
  /**
   * `0.0.0.0` binds every interface of the server, `127.0.0.1` only the server
   * itself; any other value must be an address the server actually owns (e.g.
   * its private-network IP), otherwise Docker fails to start the container.
   * Not validated by the schema on purpose: detaching a network must not make
   * the project unloadable, it makes the container fail like it would for real.
   */
  hostAddress: string;
  hostPort: number;
  containerPort: number;
  protocol: TransportProtocol;
}

export interface Placement {
  hostId: HostId;
  /** Ids from the host's `dockerNetworks`; containers only see each other on a shared one. */
  dockerNetworkIds: string[];
  publish: PortPublish[];
  /** Set exactly when the host is a Kubernetes cluster; `publish` and `dockerNetworkIds` are then empty. */
  kubernetes: KubernetesPlacement | null;
}

export type KubernetesServiceType = 'ClusterIP' | 'NodePort' | 'LoadBalancer';

export interface KubernetesPlacement {
  serviceType: KubernetesServiceType;
  /** NodePort only: 30000–32767; `null` lets the cluster pick. */
  nodePort: number | null;
}

export interface FirewallRule {
  id: string;
  /** Inclusive; a single port has `from === to`. */
  ports: { from: number; to: number };
  protocol: TransportProtocol;
  /** IPv4 CIDR (`0.0.0.0/0` for anyone), or on AWS `sg:<host name>`: instances in that host's security group. */
  source: string;
  description: string;
}

/**
 * When `enabled`, inbound traffic is denied unless a rule allows it and
 * outbound is open. When disabled the layer lets everything through.
 */
export interface Firewall {
  enabled: boolean;
  inbound: FirewallRule[];
}

export interface DockerNetwork {
  id: string;
  name: string;
  cidr: string;
}

export interface NetworkInterface {
  networkId: string;
  ip: string;
  /** Required in an AWS VPC, `null` everywhere else. */
  subnetId: string | null;
}

export type HostKind = 'server' | 'managed-database' | 'load-balancer' | 'kubernetes-cluster';

/** Whether NetworkPolicy is enforced depends on the CNI: flannel silently ignores it. */
export type KubernetesCni = 'calico' | 'cilium' | 'flannel';

export interface KubernetesNodePool {
  id: string;
  name: string;
  count: number;
  size: Resources;
}

export interface KubernetesCluster {
  distribution: 'eks' | 'gke' | 'aks' | 'k3s' | 'doks';
  version: string;
  cni: KubernetesCni;
  nodePools: KubernetesNodePool[];
  ingressController: 'ingress-nginx' | 'traefik' | null;
  /** HPA reads CPU from metrics-server; without it autoscaling never acts. */
  metricsServer: boolean;
  /** Whether cert-manager and a ClusterIssuer `letsencrypt` are installed; an Ingress with `tls: 'auto'` needs them. */
  certManager: boolean;
}

export interface AlbListener {
  id: string;
  port: number;
  protocol: 'http' | 'https';
  /** For https: the name an ACM certificate covers; `null` means no certificate. */
  certificateDomain: string | null;
  /** An HTTP listener that only answers with a redirect to HTTPS. */
  redirectToHttps: boolean;
  targets: { hostId: HostId; port: number }[];
  healthCheckPath: string;
}

export interface Host {
  id: HostId;
  name: NodeName;
  /** `managed-database` (RDS) and `load-balancer` (ALB) are AWS-only and have no SSH, Docker or ufw. */
  kind: HostKind;
  provider: HostProvider;
  region: string;
  size: Resources;
  /** System disk; only servers use it. */
  diskGb: number;
  /** `null` for a machine without a public address, e.g. behind home NAT. */
  publicIp: string | null;
  interfaces: NetworkInterface[];
  /** Provider-level filter in front of the machine: Security Group, Hetzner/DO Cloud Firewall. */
  cloudFirewall: Firewall;
  /** `ufw` on the machine itself. */
  hostFirewall: Firewall;
  dockerNetworks: DockerNetwork[];
  /** RDS or ALB DNS name, e.g. `app-db.c9x2.eu-central-1.rds.amazonaws.com`; `null` for servers. */
  endpoint: string | null;
  /** managed-database only: without it the endpoint resolves only inside the VPC. */
  publiclyAccessible: boolean;
  /** load-balancer only. */
  listeners: AlbListener[];
  /** kubernetes-cluster only. */
  kubernetes: KubernetesCluster | null;
}

export interface Subnet {
  id: string;
  name: string;
  cidr: string;
  /** e.g. `eu-central-1a`; an ALB needs subnets in at least two. */
  availabilityZone: string;
  /** The default route of the subnet's route table: a "public subnet" is just one routed to an internet gateway. */
  route: 'internet-gateway' | 'nat-gateway' | 'none';
}

/**
 * `vpc` is a provider's private network and only accepts that provider's
 * machines; `wireguard` is an overlay that can join machines anywhere.
 */
export interface PrivateNetwork {
  id: string;
  name: NodeName;
  kind: 'vpc' | 'wireguard';
  provider: HostProvider | null;
  cidr: string;
  /** AWS VPC only; empty for every other network. */
  subnets: Subnet[];
  internetGateway: boolean;
  /** Subnets holding a NAT gateway; each must route to the internet gateway itself. */
  natGatewaySubnetIds: string[];
}

export type DnsRecordType = 'A' | 'AAAA' | 'CNAME' | 'TXT';

export interface DnsRecord {
  id: string;
  /** Relative to the zone: `@` for the apex, `api`, `*.preview`. */
  name: string;
  type: DnsRecordType;
  /**
   * A literal, never a link to a host: when a server's IP changes the record
   * keeps pointing at the old one, exactly like in real DNS.
   */
  value: string;
  ttl: number;
  /** Only meaningful in Cloudflare zones: traffic goes through Cloudflare instead of straight to `value`. */
  proxied: boolean;
}

export type CloudflareSslMode = 'off' | 'flexible' | 'full' | 'strict';

export interface WafRule {
  id: string;
  description: string;
  /** Empty matches every path. */
  pathPrefix: string;
  /** IPv4 CIDR; empty matches every client. */
  sourceCidr: string;
  action: 'block' | 'challenge' | 'skip';
}

export interface CacheRule {
  id: string;
  pathPrefix: string;
  edgeTtlSec: number;
  /** Simulated share of requests answered from the edge without reaching the origin. */
  hitRatioPercent: number;
}

export interface CloudflareSettings {
  sslMode: CloudflareSslMode;
  alwaysUseHttps: boolean;
  wafRules: WafRule[];
  cacheRules: CacheRule[];
}

export interface DnsZone {
  id: string;
  domain: string;
  provider: DnsProvider;
  /** Set exactly when `provider` is `cloudflare`. */
  cloudflare: CloudflareSettings | null;
  records: DnsRecord[];
}

export interface InfraGraph {
  /** Never empty. */
  environments: Environment[];
  nodes: InfraNode[];
  hosts: Host[];
  networks: PrivateNetwork[];
  dnsZones: DnsZone[];
  networkPolicies: NetworkPolicy[];
}

export interface NetworkPolicyRule {
  id: string;
  /** Service names in the same environment (namespace); empty = any pod in the namespace. */
  fromServices: NodeName[];
  /** Allow traffic from the ingress controller. */
  fromIngress: boolean;
  /** Empty = every port. */
  ports: number[];
}

/**
 * Namespace = environment. A policy that selects a pod makes everything it
 * does not allow be dropped; pods no policy selects accept all traffic.
 */
export interface NetworkPolicy {
  id: string;
  environmentId: EnvironmentId;
  /** `null` selects every pod in the namespace (default deny when `ingress` is empty). */
  serviceName: NodeName | null;
  ingress: NetworkPolicyRule[];
}

export interface LabProject {
  schemaVersion: 7;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  graph: InfraGraph;
  /** Kept apart from the graph so dragging a card never shows up as a model change. */
  layout: Record<NodeId, Position>;
}
