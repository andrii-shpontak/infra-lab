import { z } from 'zod';
import { isHostname } from '../net/hostname';
import { cidrContains, parseCidr, parseIpv4 } from '../net/ipv4';
import { securityGroupHost } from '../net/securityGroup';
import { findCloudViolation } from './cloudInvariants';
import { findKubernetesViolation } from './kubernetesInvariants';
import { migrateProject } from './migrations';
import { NODE_NAME_PATTERN, VARIABLE_KEY_PATTERN } from './names';
import type { LabProject } from './types';

const variableSchema = z.object({
  key: z.string().regex(VARIABLE_KEY_PATTERN),
  value: z.string(),
  secret: z.boolean(),
});

const listenSchema = z.object({
  address: z.enum(['0.0.0.0', '127.0.0.1', '::']),
  port: z.number().int().min(1).max(65535),
  protocol: z.enum(['http', 'tcp']),
});

const portSchema = z.number().int().min(1).max(65535);

const cidrSchema = z.string().refine((value) => parseCidr(value) !== null, {
  error: 'must be an IPv4 CIDR whose address is the start of the network, e.g. 10.0.0.0/16',
});

const placementSchema = z.object({
  hostId: z.string(),
  dockerNetworkIds: z.array(z.string()),
  publish: z.array(
    z.object({
      hostAddress: z
        .string()
        .refine((value) => parseIpv4(value) !== null, { error: 'must be an IPv4 address' }),
      hostPort: portSchema,
      containerPort: portSchema,
      protocol: z.enum(['tcp', 'udp']),
    }),
  ),
  kubernetes: z
    .object({
      serviceType: z.enum(['ClusterIP', 'NodePort', 'LoadBalancer']),
      nodePort: portSchema.nullable(),
    })
    .nullable(),
});

const nodeBase = {
  id: z.string().min(1),
  name: z.string().regex(NODE_NAME_PATTERN),
  environmentId: z.string().min(1),
  variables: z.array(variableSchema),
  listen: z.array(listenSchema),
  placement: placementSchema.nullable(),
};

const appSourceSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('image'), image: z.string() }),
  z.object({ type: z.literal('repo'), repo: z.string(), dockerfile: z.string() }),
]);

const autoscalingSchema = z
  .object({
    min: z.number().int().min(1),
    max: z.number().int().min(1),
    targetCpuPercent: z.number().min(10).max(95),
  })
  .refine((value) => value.min <= value.max, { error: 'min must not exceed max' });

const appNodeSchema = z.object({
  ...nodeBase,
  kind: z.literal('app'),
  source: appSourceSchema,
  startCommand: z.string().nullable(),
  replicas: z.number().int().min(1),
  healthcheck: z.object({ path: z.string(), intervalSec: z.number().positive() }).nullable(),
  resources: z.object({ cpu: z.number().positive(), memoryMb: z.number().positive() }),
  performance: z.object({
    cpuMsPerRequest: z.number().positive(),
    dbQueriesPerRequest: z.number().positive(),
    dbPoolSize: z.number().int().min(1),
    peakMemoryMb: z.number().positive(),
    logMbPerDay: z.number().min(0),
  }),
  autoscaling: autoscalingSchema.nullable(),
  release: z.object({
    strategy: z.enum(['recreate', 'rolling', 'blue-green', 'canary']),
    migration: z.enum(['none', 'breaking', 'expand-contract']),
  }),
  logging: z
    .object({ maxSizeMb: z.number().positive(), maxFiles: z.number().int().min(1) })
    .nullable(),
});

const databaseNodeSchema = z.object({
  ...nodeBase,
  kind: z.literal('database'),
  engine: z.enum(['postgres', 'mysql', 'redis', 'mongo']),
  version: z.string(),
  volume: z.object({ sizeGb: z.number().positive() }).nullable(),
  performance: z.object({
    queryMs: z.number().positive(),
    maxConnections: z.number().int().min(1),
  }),
  backup: z
    .object({
      schedule: z.enum(['hourly', 'daily']),
      destination: z.enum(['named-volume', 'host-directory', 'object-storage']),
      retentionDays: z.number().int().min(1),
    })
    .nullable(),
});

const proxyRouteSchema = z.object({
  id: z.string().min(1),
  host: z.string(),
  pathPrefix: z.string(),
  targetId: z.string(),
  targetPort: z.number().int().min(1).max(65535),
});

const proxyNodeSchema = z.object({
  ...nodeBase,
  kind: z.literal('proxy'),
  engine: z.enum(['caddy', 'nginx', 'traefik', 'cloudflared', 'ingress']),
  routes: z.array(proxyRouteSchema),
  loadBalancing: z.object({
    policy: z.enum(['round-robin', 'least-connections', 'ip-hash']),
    healthChecks: z.enum(['none', 'passive', 'active']),
  }),
  tls: z.enum(['auto', 'internal', 'origin-ca', 'off']),
});

const resourcesSchema = z.object({ cpu: z.number().positive(), memoryMb: z.number().positive() });

const firewallSourceSchema = z.string().refine(
  (value) => {
    const group = securityGroupHost(value);
    return group === null ? parseCidr(value) !== null : NODE_NAME_PATTERN.test(group);
  },
  {
    error:
      'must be an IPv4 CIDR whose address is the start of the network, e.g. 10.0.0.0/16, or sg:<server name>',
  },
);

const firewallSchema = z.object({
  enabled: z.boolean(),
  inbound: z.array(
    z.object({
      id: z.string().min(1),
      ports: z.object({ from: portSchema, to: portSchema }),
      protocol: z.enum(['tcp', 'udp']),
      source: firewallSourceSchema,
      description: z.string(),
    }),
  ),
});

const hostProviderSchema = z.enum(['aws', 'hetzner', 'digitalocean', 'home']);

const albListenerSchema = z.object({
  id: z.string().min(1),
  port: portSchema,
  protocol: z.enum(['http', 'https']),
  certificateDomain: z.string().min(1).nullable(),
  redirectToHttps: z.boolean(),
  targets: z.array(z.object({ hostId: z.string(), port: portSchema })),
  healthCheckPath: z.string().startsWith('/'),
});

const hostSchema = z.object({
  id: z.string().min(1),
  name: z.string().regex(NODE_NAME_PATTERN),
  kind: z.enum(['server', 'managed-database', 'load-balancer', 'kubernetes-cluster']),
  provider: hostProviderSchema,
  region: z.string(),
  size: resourcesSchema,
  diskGb: z.number().positive(),
  publicIp: z
    .string()
    .refine((value) => parseIpv4(value) !== null, { error: 'must be an IPv4 address' })
    .nullable(),
  interfaces: z.array(
    z.object({ networkId: z.string(), ip: z.string(), subnetId: z.string().nullable() }),
  ),
  cloudFirewall: firewallSchema,
  hostFirewall: firewallSchema,
  dockerNetworks: z.array(z.object({ id: z.string().min(1), name: z.string(), cidr: cidrSchema })),
  endpoint: z.string().min(1).nullable(),
  publiclyAccessible: z.boolean(),
  listeners: z.array(albListenerSchema),
  kubernetes: z
    .object({
      distribution: z.enum(['eks', 'gke', 'aks', 'k3s', 'doks']),
      version: z.string().min(1),
      cni: z.enum(['calico', 'cilium', 'flannel']),
      nodePools: z.array(
        z.object({
          id: z.string().min(1),
          name: z.string().regex(NODE_NAME_PATTERN),
          count: z.number().int().min(0),
          size: resourcesSchema,
        }),
      ),
      ingressController: z.enum(['ingress-nginx', 'traefik']).nullable(),
      metricsServer: z.boolean(),
      certManager: z.boolean(),
    })
    .nullable(),
});

const subnetSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  cidr: cidrSchema,
  availabilityZone: z.string().min(1),
  route: z.enum(['internet-gateway', 'nat-gateway', 'none']),
});

const privateNetworkSchema = z.object({
  id: z.string().min(1),
  name: z.string().regex(NODE_NAME_PATTERN),
  kind: z.enum(['vpc', 'wireguard']),
  provider: hostProviderSchema.nullable(),
  cidr: cidrSchema,
  subnets: z.array(subnetSchema),
  internetGateway: z.boolean(),
  natGatewaySubnetIds: z.array(z.string()),
});

const cloudflareSchema = z.object({
  sslMode: z.enum(['off', 'flexible', 'full', 'strict']),
  alwaysUseHttps: z.boolean(),
  wafRules: z.array(
    z.object({
      id: z.string().min(1),
      description: z.string(),
      pathPrefix: z.string(),
      sourceCidr: z.string().refine((value) => value === '' || parseCidr(value) !== null, {
        error: 'must be empty or an IPv4 CIDR',
      }),
      action: z.enum(['block', 'challenge', 'skip']),
    }),
  ),
  cacheRules: z.array(
    z.object({
      id: z.string().min(1),
      pathPrefix: z.string(),
      edgeTtlSec: z.number().int().min(0),
      hitRatioPercent: z.number().min(0).max(100),
    }),
  ),
});

const dnsZoneSchema = z.object({
  id: z.string().min(1),
  domain: z.string(),
  provider: z.enum(['cloudflare', 'route53', 'hetzner-dns']),
  cloudflare: cloudflareSchema.nullable(),
  records: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string(),
      type: z.enum(['A', 'AAAA', 'CNAME', 'TXT']),
      value: z.string(),
      ttl: z.number(),
      proxied: z.boolean(),
    }),
  ),
});

const networkPolicySchema = z.object({
  id: z.string().min(1),
  environmentId: z.string().min(1),
  serviceName: z.string().regex(NODE_NAME_PATTERN).nullable(),
  ingress: z.array(
    z.object({
      id: z.string().min(1),
      fromServices: z.array(z.string().regex(NODE_NAME_PATTERN)),
      fromIngress: z.boolean(),
      ports: z.array(portSchema),
    }),
  ),
});

const environmentSchema = z.object({
  id: z.string().min(1),
  name: z.string().regex(NODE_NAME_PATTERN),
  tier: z.enum(['production', 'staging', 'development']),
});

export const labProjectSchema = z.object({
  schemaVersion: z.literal(7),
  id: z.string().min(1),
  name: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  graph: z.object({
    environments: z.array(environmentSchema).min(1),
    nodes: z.array(
      z.discriminatedUnion('kind', [appNodeSchema, databaseNodeSchema, proxyNodeSchema]),
    ),
    hosts: z.array(hostSchema),
    networks: z.array(privateNetworkSchema),
    dnsZones: z.array(dnsZoneSchema),
    networkPolicies: z.array(networkPolicySchema),
  }),
  layout: z.record(z.string(), z.object({ x: z.number(), y: z.number() })),
});

function formatPath(path: readonly PropertyKey[]): string {
  return path.length === 0 ? '(root)' : path.map(String).join('.');
}

const at = (...parts: (string | number)[]): string => parts.map(String).join('.');

function findTopologyViolation(project: LabProject): string | null {
  const { hosts, networks, dnsZones, nodes } = project.graph;

  const hostIds = new Set<string>();
  const hostNames = new Set<string>();
  for (const [index, host] of hosts.entries()) {
    if (hostIds.has(host.id))
      return `${at('graph.hosts', index, 'id')}: duplicate host id "${host.id}"`;
    if (hostNames.has(host.name)) {
      return `${at('graph.hosts', index, 'name')}: duplicate host name "${host.name}"`;
    }
    hostIds.add(host.id);
    hostNames.add(host.name);
  }

  const networkById = new Map<string, (typeof networks)[number]>();
  const networkNames = new Set<string>();
  for (const [index, network] of networks.entries()) {
    if (networkById.has(network.id)) {
      return `${at('graph.networks', index, 'id')}: duplicate network id "${network.id}"`;
    }
    if (networkNames.has(network.name)) {
      return `${at('graph.networks', index, 'name')}: duplicate network name "${network.name}"`;
    }
    networkById.set(network.id, network);
    networkNames.add(network.name);
  }

  const ipsInNetwork = new Set<string>();
  for (const [hostIndex, host] of hosts.entries()) {
    for (const [ifaceIndex, iface] of host.interfaces.entries()) {
      const path = at('graph.hosts', hostIndex, 'interfaces', ifaceIndex);
      const network = networkById.get(iface.networkId);
      if (!network) return `${path}.networkId: no network with id "${iface.networkId}"`;
      if (!cidrContains(network.cidr, iface.ip)) {
        return `${path}.ip: "${iface.ip}" is not inside ${network.cidr} of network "${network.name}"`;
      }
      const key = `${network.id}|${iface.ip}`;
      if (ipsInNetwork.has(key)) {
        return `${path}.ip: "${iface.ip}" is used twice in network "${network.name}"`;
      }
      ipsInNetwork.add(key);
    }
    for (const [firewallName, firewall] of [
      ['cloudFirewall', host.cloudFirewall],
      ['hostFirewall', host.hostFirewall],
    ] as const) {
      for (const [ruleIndex, rule] of firewall.inbound.entries()) {
        if (rule.ports.from > rule.ports.to) {
          return `${at('graph.hosts', hostIndex, firewallName, 'inbound', ruleIndex, 'ports')}: range start ${String(rule.ports.from)} is greater than end ${String(rule.ports.to)}`;
        }
      }
    }
  }

  for (const [index, node] of nodes.entries()) {
    const placement = node.placement;
    if (placement === null) continue;
    const path = at('graph.nodes', index, 'placement');
    const host = hosts.find((candidate) => candidate.id === placement.hostId);
    if (!host) return `${path}.hostId: no host with id "${placement.hostId}"`;
    for (const [netIndex, networkId] of placement.dockerNetworkIds.entries()) {
      if (!host.dockerNetworks.some((network) => network.id === networkId)) {
        return `${path}.dockerNetworkIds.${String(netIndex)}: host "${host.name}" has no Docker network with id "${networkId}"`;
      }
    }
  }

  for (const [index, zone] of dnsZones.entries()) {
    const path = at('graph.dnsZones', index);
    if (!isHostname(zone.domain, { requireDot: true })) {
      return `${path}.domain: "${zone.domain}" is not a domain name such as example.com`;
    }
    for (const [recordIndex, record] of zone.records.entries()) {
      const valuePath = `${path}.records.${String(recordIndex)}.value`;
      if (record.type === 'A' && parseIpv4(record.value) === null) {
        return `${valuePath}: "${record.value}" is not an IPv4 address`;
      }
      if (record.type === 'CNAME' && !isHostname(record.value)) {
        return `${valuePath}: "${record.value}" is not a host name`;
      }
    }
  }
  return null;
}

function findInvariantViolation(project: LabProject): string | null {
  const environmentIds = new Set<string>();
  const environmentNames = new Set<string>();
  for (const [index, environment] of project.graph.environments.entries()) {
    if (environmentIds.has(environment.id)) {
      return `graph.environments.${String(index)}.id: duplicate environment id "${environment.id}"`;
    }
    if (environmentNames.has(environment.name)) {
      return `graph.environments.${String(index)}.name: duplicate environment name "${environment.name}"`;
    }
    environmentIds.add(environment.id);
    environmentNames.add(environment.name);
  }

  const ids = new Set<string>();
  const names = new Set<string>();
  for (const [index, node] of project.graph.nodes.entries()) {
    if (!environmentIds.has(node.environmentId)) {
      return `graph.nodes.${String(index)}.environmentId: no environment with id "${node.environmentId}"`;
    }
    if (ids.has(node.id)) return `graph.nodes.${String(index)}.id: duplicate node id "${node.id}"`;
    const nameKey = `${node.environmentId}|${node.name}`;
    if (names.has(nameKey)) {
      return `graph.nodes.${String(index)}.name: duplicate node name "${node.name}" in this environment`;
    }
    ids.add(node.id);
    names.add(nameKey);
  }
  for (const [nodeIndex, node] of project.graph.nodes.entries()) {
    if (node.kind !== 'proxy') continue;
    for (const [routeIndex, route] of node.routes.entries()) {
      if (!ids.has(route.targetId)) {
        return `graph.nodes.${String(nodeIndex)}.routes.${String(routeIndex)}.targetId: no node with id "${route.targetId}"`;
      }
    }
  }
  return (
    findTopologyViolation(project) ??
    findCloudViolation(project) ??
    findKubernetesViolation(project)
  );
}

export function parseProject(
  input: unknown,
): { ok: true; project: LabProject } | { ok: false; error: string } {
  const migrated = migrateProject(input);
  if (!migrated.ok) return migrated;
  const result = labProjectSchema.safeParse(migrated.value);
  if (!result.success) {
    const error = result.error.issues
      .map((issue) => `${formatPath(issue.path)}: ${issue.message}`)
      .join('; ');
    return { ok: false, error };
  }
  const violation = findInvariantViolation(result.data);
  if (violation !== null) return { ok: false, error: violation };
  return { ok: true, project: result.data };
}
