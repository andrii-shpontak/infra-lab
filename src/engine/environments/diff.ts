import type { InfraGraph, InfraNode, Placement } from '../model/types';
import { nodesIn } from './helpers';
import type { EnvChange, EnvDiff, EnvField } from './types';

const FIELD_ORDER: EnvField[] = [
  'source',
  'startCommand',
  'replicas',
  'healthcheck',
  'resources',
  'performance',
  'autoscaling',
  'release',
  'logging',
  'listen',
  'engine',
  'version',
  'volume',
  'backup',
  'routes',
  'loadBalancing',
  'placement',
];

const FIELD_LABELS: Record<string, string> = {
  source: 'Source',
  startCommand: 'Start command',
  replicas: 'Replicas',
  healthcheck: 'Healthcheck',
  resources: 'Resources',
  performance: 'Performance',
  autoscaling: 'Autoscaling',
  release: 'Release',
  logging: 'Log rotation',
  backup: 'Backups',
  loadBalancing: 'Load balancing',
  listen: 'Listen ports',
  engine: 'Engine',
  version: 'Version',
  volume: 'Volume',
  routes: 'Routes',
  placement: 'Placement',
};

/** Fields that exist on a node of that kind, in `FIELD_ORDER`. */
function fieldsOf(node: InfraNode): EnvField[] {
  switch (node.kind) {
    case 'app':
      return [
        'source',
        'startCommand',
        'replicas',
        'healthcheck',
        'resources',
        'performance',
        'autoscaling',
        'release',
        'logging',
        'listen',
        'placement',
      ];
    case 'database':
      return ['performance', 'listen', 'engine', 'version', 'volume', 'backup', 'placement'];
    case 'proxy':
      return ['listen', 'engine', 'routes', 'loadBalancing', 'placement'];
  }
}

function describeNode(node: InfraNode): string {
  switch (node.kind) {
    case 'app':
      return node.source.type === 'image' ? `app ${node.source.image}` : `app ${node.source.repo}`;
    case 'database':
      return `${node.engine} ${node.version}`;
    case 'proxy':
      return `${node.engine} proxy`;
  }
}

const plural = (count: number, noun: string): string =>
  `${String(count)} ${noun}${count === 1 ? '' : 's'}`;

function routeLines(graph: InfraGraph, node: InfraNode): string[] {
  if (node.kind !== 'proxy') return [];
  return node.routes
    .map((route) => {
      const target = graph.nodes.find((candidate) => candidate.id === route.targetId);
      return `${route.host === '' ? '*' : route.host}${route.pathPrefix} → ${target?.name ?? route.targetId}:${String(route.targetPort)}`;
    })
    .sort();
}

function placementText(graph: InfraGraph, placement: Placement | null): string {
  if (placement === null) return 'not deployed';
  const host = graph.hosts.find((candidate) => candidate.id === placement.hostId);
  const networks = placement.dockerNetworkIds.map(
    (id) => host?.dockerNetworks.find((network) => network.id === id)?.name ?? id,
  );
  return `${host?.name ?? placement.hostId} (${networks.join(', ')})`;
}

function placementKey(placement: Placement | null): string {
  if (placement === null) return 'none';
  return JSON.stringify({
    hostId: placement.hostId,
    networks: [...placement.dockerNetworkIds].sort(),
    publish: placement.publish,
  });
}

/** Display text and a comparison key for one field of a node. */
function fieldValue(
  graph: InfraGraph,
  node: InfraNode,
  field: EnvField,
): { text: string; key: string } {
  const same = (text: string, key: string = text) => ({ text, key });
  switch (field) {
    case 'source':
      if (node.kind !== 'app') return same('');
      return node.source.type === 'image'
        ? same(node.source.image, JSON.stringify(node.source))
        : same(`${node.source.repo} (${node.source.dockerfile})`, JSON.stringify(node.source));
    case 'startCommand':
      return node.kind === 'app' ? same(node.startCommand ?? 'image default') : same('');
    case 'replicas':
      return node.kind === 'app' ? same(plural(node.replicas, 'replica')) : same('');
    case 'healthcheck':
      return node.kind === 'app' && node.healthcheck !== null
        ? same(`GET ${node.healthcheck.path} every ${String(node.healthcheck.intervalSec)}s`)
        : same('none');
    case 'resources':
      return node.kind === 'app'
        ? same(`${String(node.resources.cpu)} CPU, ${String(node.resources.memoryMb)} MB`)
        : same('');
    case 'performance':
      if (node.kind === 'app') {
        const p = node.performance;
        return same(
          `${String(p.cpuMsPerRequest)} ms CPU · ${String(p.dbQueriesPerRequest)} ${p.dbQueriesPerRequest === 1 ? 'query' : 'queries'} · pool ${String(p.dbPoolSize)} · peak ${String(p.peakMemoryMb)} MB · ${String(p.logMbPerDay)} MB logs/day`,
        );
      }
      return node.kind === 'database'
        ? same(
            `${String(node.performance.queryMs)} ms/query · ${String(node.performance.maxConnections)} connections`,
          )
        : same('');
    case 'autoscaling':
      return node.kind === 'app' && node.autoscaling !== null
        ? same(
            `${String(node.autoscaling.min)}–${String(node.autoscaling.max)} at ${String(node.autoscaling.targetCpuPercent)}% CPU`,
          )
        : same('off');
    case 'release':
      return node.kind === 'app'
        ? same(`${node.release.strategy} · ${node.release.migration}`)
        : same('');
    case 'logging':
      return node.kind === 'app' && node.logging !== null
        ? same(`${String(node.logging.maxFiles)} × ${String(node.logging.maxSizeMb)} MB`)
        : same('unbounded');
    case 'backup':
      return node.kind === 'database' && node.backup !== null
        ? same(
            `${node.backup.schedule} to ${node.backup.destination}, ${String(node.backup.retentionDays)} days`,
          )
        : same('none');
    case 'loadBalancing':
      return node.kind === 'proxy'
        ? same(`${node.loadBalancing.policy} · ${node.loadBalancing.healthChecks}`)
        : same('');
    case 'listen':
      return same(
        node.listen.length === 0
          ? 'none'
          : node.listen.map((l) => `${l.address}:${String(l.port)} (${l.protocol})`).join(', '),
      );
    case 'engine':
      return node.kind === 'app' ? same('') : same(node.engine);
    case 'version':
      return node.kind === 'database' ? same(node.version) : same('');
    case 'volume':
      return node.kind === 'database' && node.volume !== null
        ? same(`${String(node.volume.sizeGb)} GB`)
        : same('none');
    case 'routes': {
      const lines = routeLines(graph, node);
      return same(lines.length === 0 ? 'none' : lines.join(', '), JSON.stringify(lines));
    }
    case 'placement':
      return same(placementText(graph, node.placement), placementKey(node.placement));
    default:
      return same('');
  }
}

const NOTES: Partial<Record<EnvField, string>> = {
  replicas: 'Usually sized per environment.',
  resources: 'Usually sized per environment.',
  performance: 'Usually sized per environment.',
  autoscaling: 'Usually sized per environment.',
  routes: 'Routes carry per-environment domains.',
  placement: 'Each environment is placed on its servers separately.',
};

function variableChanges(
  name: string,
  source: InfraNode,
  target: InfraNode,
  targetEnvironment: string,
): EnvChange[] {
  const changes: EnvChange[] = [];
  const keys = [...new Set([...source.variables, ...target.variables].map((v) => v.key))].sort();
  for (const key of keys) {
    const s = source.variables.find((v) => v.key === key);
    const t = target.variables.find((v) => v.key === key);
    const secret = (s?.secret ?? false) || (t?.secret ?? false);
    const base = {
      id: `${name}:variables.${key}`,
      nodeName: name,
      kind: 'set-field' as const,
      field: `variables.${key}` as const,
      label: `Variable ${key}`,
      sourceValue: secret || s === undefined ? null : s.value,
      targetValue: secret || t === undefined ? null : t.value,
      secret,
    };
    if (s !== undefined && t === undefined) {
      changes.push({
        ...base,
        promotable: true,
        recommended: true,
        note: s.secret ? `Copied without its value: set a ${targetEnvironment} secret.` : null,
      });
    } else if (s === undefined && t !== undefined) {
      changes.push({
        ...base,
        promotable: true,
        recommended: false,
        note: `Promoting removes it from ${targetEnvironment}.`,
      });
    } else if (s !== undefined && t !== undefined && s.value !== t.value) {
      changes.push(
        secret
          ? {
              ...base,
              promotable: false,
              recommended: false,
              note: 'Secrets are set per environment.',
            }
          : {
              ...base,
              promotable: true,
              recommended: false,
              note: 'Values usually differ per environment (domains, URLs).',
            },
      );
    }
  }
  return changes;
}

/** What promoting `sourceId` into `targetId` would change; services are matched by name. */
export function diffEnvironments(graph: InfraGraph, sourceId: string, targetId: string): EnvDiff {
  const targetEnvironment = graph.environments.find((e) => e.id === targetId)?.name ?? targetId;
  const sources = new Map(nodesIn(graph, sourceId).map((node) => [node.name, node]));
  const targets = new Map(nodesIn(graph, targetId).map((node) => [node.name, node]));
  const names = [...new Set([...sources.keys(), ...targets.keys()])].sort();
  const changes: EnvChange[] = [];

  for (const name of names) {
    const s = sources.get(name);
    const t = targets.get(name);
    const wholeService = {
      id: name,
      nodeName: name,
      field: null,
      secret: false,
      promotable: true,
    };
    if (s !== undefined && t === undefined) {
      changes.push({
        ...wholeService,
        kind: 'add-node',
        label: `Add ${name}`,
        sourceValue: describeNode(s),
        targetValue: null,
        recommended: true,
        note: null,
      });
      continue;
    }
    if (s === undefined && t !== undefined) {
      changes.push({
        ...wholeService,
        kind: 'remove-node',
        label: `Remove ${name}`,
        sourceValue: null,
        targetValue: describeNode(t),
        recommended: false,
        note: `Promoting removes it from ${targetEnvironment}.`,
      });
      continue;
    }
    if (s === undefined || t === undefined) continue;

    if (s.kind !== t.kind) {
      changes.push({
        id: `${name}:source`,
        nodeName: name,
        kind: 'set-field',
        field: 'source',
        label: FIELD_LABELS['source'] ?? 'Source',
        sourceValue: describeNode(s),
        targetValue: describeNode(t),
        secret: false,
        promotable: false,
        recommended: false,
        note: 'Different kinds of service share this name; rename one of them.',
      });
      continue;
    }

    const fields = FIELD_ORDER.filter((field) => fieldsOf(s).includes(field));
    for (const field of fields) {
      const sv = fieldValue(graph, s, field);
      const tv = fieldValue(graph, t, field);
      if (sv.key === tv.key) continue;
      const promotable = field !== 'placement';
      const note = NOTES[field] ?? null;
      changes.push({
        id: `${name}:${field}`,
        nodeName: name,
        kind: 'set-field',
        field,
        label: FIELD_LABELS[field] ?? field,
        sourceValue: sv.text,
        targetValue: tv.text,
        secret: false,
        promotable,
        recommended: promotable && note === null,
        note,
      });
    }
    changes.push(...variableChanges(name, s, t, targetEnvironment));
  }
  return { sourceId, targetId, changes };
}
