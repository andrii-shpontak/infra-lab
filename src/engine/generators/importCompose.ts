import { parseDocument } from 'yaml';
import { createDockerNetwork, createNode } from '../graph/factories';
import { uniqueName, RESERVED_VARIABLE_KEYS, VARIABLE_KEY_PATTERN } from '../model/names';
import type {
  AppNode,
  DatabaseEngine,
  Host,
  InfraGraph,
  InfraNode,
  ListenSpec,
  PortPublish,
  ProxyEngine,
  Variable,
} from '../model/types';
import type { Random } from '../random';
import { SECRET_KEY_PATTERN } from '../variables/secretKey';
import type { ComposeImportOptions, ComposeImportResult } from './types';

type YamlMap = Record<string, unknown>;

function isRecord(value: unknown): value is YamlMap {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const HANDLED_KEYS = new Set([
  'image',
  'build',
  'command',
  'environment',
  'ports',
  'expose',
  'volumes',
  'networks',
  'healthcheck',
  'deploy',
  'logging',
  'restart',
]);

const HTTP_PORTS = [80, 443, 3000, 8000, 8080];

const DATABASE_BY_IMAGE: { prefix: string; engine: DatabaseEngine }[] = [
  { prefix: 'postgres', engine: 'postgres' },
  { prefix: 'postgis', engine: 'postgres' },
  { prefix: 'mysql', engine: 'mysql' },
  { prefix: 'mariadb', engine: 'mysql' },
  { prefix: 'redis', engine: 'redis' },
  { prefix: 'valkey', engine: 'redis' },
  { prefix: 'mongo', engine: 'mongo' },
];

const PROXY_ENGINES: ProxyEngine[] = ['caddy', 'nginx', 'traefik'];

interface ImageRef {
  name: string;
  tag: string | null;
}

function parseImage(image: string): ImageRef {
  const withoutDigest = image.split('@')[0] ?? image;
  const last = withoutDigest.split('/').pop() ?? withoutDigest;
  const [name = '', tag] = last.split(':');
  return { name: name.toLowerCase(), tag: tag ?? null };
}

export function toNodeName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/^[^a-z]+/, '')
    .slice(0, 63)
    .replace(/-+$/, '');
  return cleaned === '' ? 'service' : cleaned;
}

interface ParsedPort {
  address: string;
  host: number | null;
  container: number;
  protocol: 'tcp' | 'udp';
}

function toPort(text: string): number | null {
  return /^\d+$/.test(text) ? Number(text) : null;
}

function parsePort(entry: unknown): ParsedPort | null {
  if (typeof entry === 'number')
    return { address: '0.0.0.0', host: null, container: entry, protocol: 'tcp' };
  if (isRecord(entry)) {
    const container = Number(entry['target']);
    if (!Number.isInteger(container)) return null;
    const published = entry['published'] === undefined ? null : Number(entry['published']);
    return {
      address: typeof entry['host_ip'] === 'string' ? entry['host_ip'] : '0.0.0.0',
      host: published !== null && Number.isInteger(published) ? published : null,
      container,
      protocol: entry['protocol'] === 'udp' ? 'udp' : 'tcp',
    };
  }
  if (typeof entry !== 'string') return null;
  const [spec = '', proto] = entry.split('/');
  const parts = spec.split(':');
  const container = toPort(parts[parts.length - 1] ?? '');
  if (container === null) return null;
  const protocol = proto === 'udp' ? 'udp' : 'tcp';
  if (parts.length === 1) return { address: '0.0.0.0', host: null, container, protocol };
  const host = toPort(parts[parts.length - 2] ?? '');
  if (host === null) return null;
  const address = parts.length === 3 ? (parts[0] ?? '0.0.0.0') : '0.0.0.0';
  return { address, host, container, protocol };
}

function environmentEntries(value: unknown): [string, string][] {
  if (Array.isArray(value)) {
    return value.flatMap((item): [string, string][] => {
      if (typeof item !== 'string') return [];
      const index = item.indexOf('=');
      return index === -1 ? [[item, '']] : [[item.slice(0, index), item.slice(index + 1)]];
    });
  }
  if (isRecord(value)) {
    return Object.entries(value).map(([key, item]): [string, string] => [
      key,
      typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean'
        ? String(item)
        : '',
    ]);
  }
  return [];
}

function seconds(text: string): number {
  let total = 0;
  for (const [, amount, unit] of text.matchAll(/(\d+)(h|m|s)/g)) {
    total += Number(amount) * (unit === 'h' ? 3600 : unit === 'm' ? 60 : 1);
  }
  return total > 0 ? total : 30;
}

function megabytes(value: unknown): number | null {
  if (typeof value === 'number') return Math.max(1, Math.round(value / 1024 / 1024));
  if (typeof value !== 'string') return null;
  const match = /^(\d+(?:\.\d+)?)\s*([kmg]?)b?$/i.exec(value.trim());
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = (match[2] ?? '').toLowerCase();
  const factor = unit === 'g' ? 1024 : unit === 'k' ? 1 / 1024 : 1;
  return Math.max(1, Math.round(amount * factor));
}

/** Compose reads `$$` as a literal `$`; `${VAR}` is interpolation the lab has no equivalent for. */
function unescapeCompose(value: string): { text: string; interpolation: string | null } {
  let interpolation: string | null = null;
  const text = value.replace(/\$\$|\$\{[^}]*\}/g, (match) => {
    if (match === '$$') return '$';
    interpolation ??= match;
    return match;
  });
  return { text, interpolation };
}

function linkServices(value: string, selfName: string, names: Map<string, string>): string {
  let result = value;
  for (const [composeName, nodeName] of names) {
    if (composeName === selfName) continue;
    const reference = `\${{${nodeName}.HOST}}`;
    result = result.replaceAll(`//${composeName}:`, () => `//${reference}:`);
    result = result.replaceAll(`@${composeName}:`, () => `@${reference}:`);
    if (result === composeName) result = reference;
  }
  return result;
}

export function dockerNetworkIds(host: Host, names: string[], random: Random): string[] {
  const wanted = names.length > 0 ? names : ['default'];
  return wanted.map((name) => {
    const existing = host.dockerNetworks.find((network) => network.name === name);
    if (existing) return existing.id;
    const created = createDockerNetwork(host, random);
    created.name = name;
    host.dockerNetworks.push(created);
    return created.id;
  });
}

function networkNames(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string');
  return isRecord(value) ? Object.keys(value) : [];
}

function commandText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(String).join(' ');
  return null;
}

interface Pending {
  composeName: string;
  definition: YamlMap;
  node: InfraNode;
}

function createFromService(
  graph: InfraGraph,
  composeName: string,
  definition: YamlMap,
  environmentId: string,
  random: Random,
  notes: string[],
): InfraNode | null {
  const image = typeof definition['image'] === 'string' ? definition['image'] : null;
  const build = definition['build'];
  if (build === undefined && image === null) {
    notes.push(`Skipped ${composeName}: it has neither an image nor a build.`);
    return null;
  }
  const ref = image === null ? null : parseImage(image);

  if (build === undefined && ref !== null) {
    const database = DATABASE_BY_IMAGE.find((entry) => ref.name.startsWith(entry.prefix));
    if (database) {
      const node = createNode(
        { kind: 'database', engine: database.engine },
        graph,
        random,
        environmentId,
      );
      if (node.kind !== 'database') return null;
      if (ref.tag !== null && ref.tag !== 'latest') node.version = ref.tag;
      if (ref.name !== database.engine) {
        notes.push(
          `Imported ${image ?? ref.name} as ${database.engine}:${node.version}: the lab only models the stock image.`,
        );
      }
      return node;
    }
    const engine = PROXY_ENGINES.find((candidate) => ref.name.startsWith(candidate));
    if (engine) {
      notes.push(
        `Routes of ${composeName} are not imported: its config file is not part of the compose file, so add the routes in the proxy's Routes tab.`,
      );
      return createNode({ kind: 'proxy', engine }, graph, random, environmentId);
    }
  }

  const node = createNode({ kind: 'app' }, graph, random, environmentId);
  if (node.kind !== 'app') return null;
  if (build !== undefined) {
    const context =
      typeof build === 'string' ? build : isRecord(build) ? build['context'] : undefined;
    const dockerfile =
      isRecord(build) && typeof build['dockerfile'] === 'string'
        ? build['dockerfile']
        : 'Dockerfile';
    const repo = typeof context === 'string' ? context : '.';
    node.source = { type: 'repo', repo, dockerfile };
    notes.push(
      `${composeName} builds from ${repo}: the lab models a repo source, so point it at the real repository in the Source tab.`,
    );
  } else if (image !== null) {
    node.source = { type: 'image', image };
  }
  return node;
}

function applyHealthcheck(node: AppNode, definition: YamlMap, notes: string[]): void {
  const healthcheck = definition['healthcheck'];
  if (!isRecord(healthcheck) || healthcheck['disable'] === true) return;
  const test = healthcheck['test'];
  const text = Array.isArray(test)
    ? test.map(String).join(' ')
    : typeof test === 'string'
      ? test
      : '';
  const match = /https?:\/\/[^/\s"']+(\/[^\s"'|)]*)?/.exec(text);
  if (!match) {
    notes.push(
      `Skipped healthcheck on ${node.name}: the lab only models HTTP checks, and no URL was found in it.`,
    );
    return;
  }
  const interval = healthcheck['interval'];
  node.healthcheck = {
    path: match[1] ?? '/',
    intervalSec: typeof interval === 'string' ? seconds(interval) : 30,
  };
}

function applyDeploy(node: AppNode, definition: YamlMap): void {
  const deploy = definition['deploy'];
  if (!isRecord(deploy)) return;
  const replicas = Number(deploy['replicas']);
  if (Number.isInteger(replicas) && replicas > 0) node.replicas = replicas;
  const resources = deploy['resources'];
  const limits = isRecord(resources) ? resources['limits'] : undefined;
  if (!isRecord(limits)) return;
  const cpu = Number(limits['cpus']);
  if (Number.isFinite(cpu) && cpu > 0) node.resources.cpu = cpu;
  const memory = megabytes(limits['memory']);
  if (memory !== null) {
    node.resources.memoryMb = memory;
    // An imported limit says nothing about the peak: half of it keeps a small limit from being an OOM kill on arrival.
    node.performance.peakMemoryMb = Math.min(256, Math.round(memory / 2));
  }
}

/** Only json-file rotation is modelled; other drivers (`local`, `syslog`) have their own limits. */
function applyLogging(node: AppNode, definition: YamlMap, notes: string[]): void {
  const logging = definition['logging'];
  if (!isRecord(logging)) return;
  const driver = logging['driver'];
  const options = logging['options'];
  if (!isRecord(options)) return;
  if (driver !== undefined && driver !== 'json-file') {
    notes.push(`Skipped logging on ${node.name}: only the json-file driver is modelled.`);
    return;
  }
  const maxSizeMb = megabytes(options['max-size']);
  if (maxSizeMb === null) return;
  const maxFiles = Number(options['max-file'] ?? 1);
  node.logging = {
    maxSizeMb,
    maxFiles: Number.isInteger(maxFiles) && maxFiles > 0 ? maxFiles : 1,
  };
}

function importVariables(
  node: InfraNode,
  composeName: string,
  definition: YamlMap,
  names: Map<string, string>,
  notes: string[],
): void {
  const variables: Variable[] = [];
  for (const [key, raw] of environmentEntries(definition['environment'])) {
    if ((RESERVED_VARIABLE_KEYS as readonly string[]).includes(key)) {
      notes.push(`Skipped ${key} on ${node.name}: the lab provides HOST and PORT itself.`);
      continue;
    }
    if (!VARIABLE_KEY_PATTERN.test(key)) {
      notes.push(`Skipped ${key} on ${node.name}: it is not a valid variable name.`);
      continue;
    }
    const { text, interpolation } = unescapeCompose(raw);
    if (interpolation !== null) {
      notes.push(`Set ${key}: it came from the compose interpolation ${interpolation}.`);
    }
    variables.push({
      key,
      value: linkServices(text, composeName, names),
      secret: SECRET_KEY_PATTERN.test(key),
    });
  }
  node.variables = variables;
}

function importListen(node: InfraNode, ports: ParsedPort[], exposed: number[]): void {
  const containerPorts = [
    ...ports.filter((port) => port.protocol === 'tcp').map((port) => port.container),
    ...exposed,
  ];
  const unique = [...new Set(containerPorts)];
  if (unique.length === 0) return;
  node.listen = unique.map((port): ListenSpec => ({
    address: '0.0.0.0',
    port,
    protocol: HTTP_PORTS.includes(port) ? 'http' : 'tcp',
  }));
}

export function importCompose(
  graph: InfraGraph,
  yamlText: string,
  environmentId: string,
  options: ComposeImportOptions,
  random: Random,
): ComposeImportResult | { error: string } {
  const document = parseDocument(yamlText);
  const firstError = document.errors[0];
  if (firstError) return { error: `This is not valid YAML: ${firstError.message}` };
  const data: unknown = document.toJS();
  if (!isRecord(data)) {
    return { error: 'This does not look like a compose file: the top level must be a mapping.' };
  }
  const services = data['services'];
  if (!isRecord(services) || Object.keys(services).length === 0) {
    return { error: 'This compose file has no services: add a `services:` section.' };
  }

  const notes: string[] = [];
  const host = graph.hosts.find((candidate) => candidate.id === options.hostId) ?? null;
  const taken = graph.nodes.filter((n) => n.environmentId === environmentId).map((n) => n.name);
  const pending: Pending[] = [];
  const names = new Map<string, string>();

  for (const [composeName, definition] of Object.entries(services)) {
    if (!isRecord(definition)) {
      notes.push(`Skipped ${composeName}: its definition is not a mapping.`);
      continue;
    }
    const node = createFromService(graph, composeName, definition, environmentId, random, notes);
    if (node === null) continue;
    node.name = uniqueName(toNodeName(composeName), taken);
    taken.push(node.name);
    if (node.name !== composeName) notes.push(`Renamed ${composeName} to ${node.name}.`);
    names.set(composeName, node.name);
    pending.push({ composeName, definition, node });
  }

  for (const { composeName, definition, node } of pending) {
    importVariables(node, composeName, definition, names, notes);

    const portsValue = definition['ports'];
    const ports = (Array.isArray(portsValue) ? portsValue : []).flatMap((entry) => {
      const parsed = parsePort(entry);
      if (parsed === null)
        notes.push(`Skipped a port of ${node.name}: "${String(entry)}" is not supported.`);
      return parsed === null ? [] : [parsed];
    });
    const expose = Array.isArray(definition['expose'])
      ? definition['expose'].map((item) => Number(item)).filter(Number.isInteger)
      : [];
    importListen(node, ports, expose);

    if (node.kind === 'app') {
      const command = commandText(definition['command']);
      if (command !== null) node.startCommand = command;
      applyHealthcheck(node, definition, notes);
      applyDeploy(node, definition);
      applyLogging(node, definition, notes);
      if (definition['volumes'] !== undefined) {
        notes.push(`Skipped volumes on ${node.name}: the lab models volumes on databases only.`);
      }
    } else {
      if (node.kind === 'database') {
        const mounted = Array.isArray(definition['volumes']) && definition['volumes'].length > 0;
        node.volume = mounted ? { sizeGb: 10 } : null;
      }
      for (const key of ['command', 'healthcheck', 'deploy', 'logging']) {
        if (definition[key] !== undefined) {
          notes.push(`Skipped ${key} on ${node.name}: the lab models it on apps only.`);
        }
      }
    }
    for (const key of Object.keys(definition)) {
      if (HANDLED_KEYS.has(key)) continue;
      notes.push(
        key === 'depends_on'
          ? `Skipped depends_on on ${node.name}: the lab draws edges from variables.`
          : `Skipped ${key} on ${node.name}: the lab does not model it.`,
      );
    }

    if (host !== null) {
      const publish: PortPublish[] = ports.flatMap((port) =>
        port.host === null
          ? []
          : [
              {
                hostAddress: port.address,
                hostPort: port.host,
                containerPort: port.container,
                protocol: port.protocol,
              },
            ],
      );
      node.placement = {
        hostId: host.id,
        dockerNetworkIds: dockerNetworkIds(host, networkNames(definition['networks']), random),
        publish,
        kubernetes: null,
      };
    }
    graph.nodes.push(node);
  }

  return { nodeIds: pending.map((entry) => entry.node.id), notes };
}
