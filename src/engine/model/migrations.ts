import {
  DEFAULT_APP_PERFORMANCE,
  DEFAULT_DISK_GB,
  DEFAULT_ORIGIN_TLS,
  defaultCloudflareSettings,
  DEFAULT_DATABASE_PERFORMANCE,
  DEFAULT_LOAD_BALANCING,
  DEFAULT_RELEASE,
} from './defaults';
import type { DatabaseEngine, ProxyEngine } from './types';

export type MigrationResult = { ok: true; value: unknown } | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function migrateV1(project: Record<string, unknown>): Record<string, unknown> {
  const graph = project['graph'];
  if (!isRecord(graph)) return { ...project, schemaVersion: 2 };
  const nodes = graph['nodes'];
  return {
    ...project,
    schemaVersion: 2,
    graph: {
      ...graph,
      nodes: Array.isArray(nodes)
        ? nodes.map((node: unknown) => (isRecord(node) ? { ...node, placement: null } : node))
        : nodes,
      hosts: [],
      networks: [],
      dnsZones: [],
    },
  };
}

const PRODUCTION_ENVIRONMENT_ID = 'env-production';

function migrateV2(project: Record<string, unknown>): Record<string, unknown> {
  const graph = project['graph'];
  if (!isRecord(graph)) return { ...project, schemaVersion: 3 };
  const nodes = graph['nodes'];
  return {
    ...project,
    schemaVersion: 3,
    graph: {
      ...graph,
      environments: [{ id: PRODUCTION_ENVIRONMENT_ID, name: 'production', tier: 'production' }],
      nodes: Array.isArray(nodes)
        ? nodes.map((node: unknown) =>
            isRecord(node) ? { ...node, environmentId: PRODUCTION_ENVIRONMENT_ID } : node,
          )
        : nodes,
    },
  };
}

function isDatabaseEngine(value: unknown): value is DatabaseEngine {
  return typeof value === 'string' && Object.hasOwn(DEFAULT_DATABASE_PERFORMANCE, value);
}

function migrateNodeV3(node: unknown): unknown {
  if (!isRecord(node)) return node;
  switch (node['kind']) {
    case 'app':
      return {
        ...node,
        performance: { ...DEFAULT_APP_PERFORMANCE },
        autoscaling: null,
        release: { ...DEFAULT_RELEASE },
      };
    case 'database': {
      const engine = node['engine'];
      return isDatabaseEngine(engine)
        ? { ...node, performance: { ...DEFAULT_DATABASE_PERFORMANCE[engine] } }
        : node;
    }
    case 'proxy':
      return { ...node, loadBalancing: { ...DEFAULT_LOAD_BALANCING } };
    default:
      return node;
  }
}

function migrateV3(project: Record<string, unknown>): Record<string, unknown> {
  const graph = project['graph'];
  if (!isRecord(graph)) return { ...project, schemaVersion: 4 };
  const nodes = graph['nodes'];
  return {
    ...project,
    schemaVersion: 4,
    graph: { ...graph, nodes: Array.isArray(nodes) ? nodes.map(migrateNodeV3) : nodes },
  };
}

function isProxyEngine(value: unknown): value is ProxyEngine {
  return typeof value === 'string' && Object.hasOwn(DEFAULT_ORIGIN_TLS, value);
}

function mapList(value: unknown, change: (item: unknown) => unknown): unknown {
  return Array.isArray(value) ? value.map(change) : value;
}

function migrateHostV4(host: unknown): unknown {
  if (!isRecord(host)) return host;
  return {
    ...host,
    kind: 'server',
    endpoint: null,
    publiclyAccessible: false,
    listeners: [],
    interfaces: mapList(host['interfaces'], (iface) =>
      isRecord(iface) ? { ...iface, subnetId: null } : iface,
    ),
  };
}

function migrateV4(project: Record<string, unknown>): Record<string, unknown> {
  const graph = project['graph'];
  if (!isRecord(graph)) return { ...project, schemaVersion: 5 };
  return {
    ...project,
    schemaVersion: 5,
    graph: {
      ...graph,
      nodes: mapList(graph['nodes'], (node) =>
        isRecord(node) && node['kind'] === 'proxy'
          ? {
              ...node,
              tls: isProxyEngine(node['engine']) ? DEFAULT_ORIGIN_TLS[node['engine']] : 'off',
            }
          : node,
      ),
      hosts: mapList(graph['hosts'], migrateHostV4),
      networks: mapList(graph['networks'], (network) =>
        isRecord(network)
          ? { ...network, subnets: [], internetGateway: false, natGatewaySubnetIds: [] }
          : network,
      ),
      dnsZones: mapList(graph['dnsZones'], (zone) =>
        isRecord(zone)
          ? {
              ...zone,
              cloudflare: zone['provider'] === 'cloudflare' ? defaultCloudflareSettings() : null,
            }
          : zone,
      ),
    },
  };
}

function migrateV5(project: Record<string, unknown>): Record<string, unknown> {
  const graph = project['graph'];
  if (!isRecord(graph)) return { ...project, schemaVersion: 6 };
  return {
    ...project,
    schemaVersion: 6,
    graph: {
      ...graph,
      nodes: mapList(graph['nodes'], (node) =>
        isRecord(node) && isRecord(node['placement'])
          ? { ...node, placement: { ...node['placement'], kubernetes: null } }
          : node,
      ),
      hosts: mapList(graph['hosts'], (host) =>
        isRecord(host) ? { ...host, kubernetes: null } : host,
      ),
      networkPolicies: [],
    },
  };
}

function migrateAppV6(node: Record<string, unknown>): Record<string, unknown> {
  const resources = node['resources'];
  const memoryMb = isRecord(resources) ? resources['memoryMb'] : undefined;
  const peakMemoryMb =
    typeof memoryMb === 'number'
      ? Math.min(DEFAULT_APP_PERFORMANCE.peakMemoryMb, Math.round(memoryMb / 2))
      : DEFAULT_APP_PERFORMANCE.peakMemoryMb;
  const performance = isRecord(node['performance']) ? node['performance'] : {};
  return {
    ...node,
    performance: { ...performance, peakMemoryMb, logMbPerDay: DEFAULT_APP_PERFORMANCE.logMbPerDay },
    logging: null,
  };
}

function migrateV6(project: Record<string, unknown>): Record<string, unknown> {
  const graph = project['graph'];
  if (!isRecord(graph)) return { ...project, schemaVersion: 7 };
  return {
    ...project,
    schemaVersion: 7,
    graph: {
      ...graph,
      nodes: mapList(graph['nodes'], (node) => {
        if (!isRecord(node)) return node;
        if (node['kind'] === 'app') return migrateAppV6(node);
        if (node['kind'] === 'database') return { ...node, backup: null };
        return node;
      }),
      hosts: mapList(graph['hosts'], (host) => {
        if (!isRecord(host)) return host;
        const kubernetes = host['kubernetes'];
        return {
          ...host,
          diskGb: DEFAULT_DISK_GB,
          kubernetes: isRecord(kubernetes) ? { ...kubernetes, certManager: true } : kubernetes,
        };
      }),
    },
  };
}

/** Brings a saved project of any known version up to the current schema; validation happens afterwards. */
export function migrateProject(input: unknown): MigrationResult {
  if (!isRecord(input)) return { ok: true, value: input };
  const version = input['schemaVersion'];
  if (version === 1) {
    return {
      ok: true,
      value: migrateV6(migrateV5(migrateV4(migrateV3(migrateV2(migrateV1(input)))))),
    };
  }
  if (version === 2) {
    return { ok: true, value: migrateV6(migrateV5(migrateV4(migrateV3(migrateV2(input))))) };
  }
  if (version === 3) return { ok: true, value: migrateV6(migrateV5(migrateV4(migrateV3(input)))) };
  if (version === 4) return { ok: true, value: migrateV6(migrateV5(migrateV4(input))) };
  if (version === 5) return { ok: true, value: migrateV6(migrateV5(input)) };
  if (version === 6) return { ok: true, value: migrateV6(input) };
  if (typeof version === 'number' && version !== 7) {
    return { ok: false, error: `Unsupported schemaVersion ${String(version)}` };
  }
  return { ok: true, value: input };
}
