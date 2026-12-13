import { DATA_PATH, hasBackupSidecar, hasBackupVolume } from '../generators/compose';
import { isCluster } from '../graph/kubernetes';
import type { Host, InfraGraph, InfraNode } from '../model/types';
import { hostDisk, localBackupGb, logSizeMb, imageGb, dataGb } from '../resources/disk';
import { hostMemory, type MemoryContainer } from '../resources/memory';
import { containerState } from '../resources/state';
import { columns, hash, hex } from './format';
import { currentHost, failure, output, type TerminalContext, type TerminalResult } from './types';

const MB_PER_GB = 1024;

/** Boot time of the simulated servers; `dmesg -T` counts uptime from here. */
const BOOT = Date.UTC(2026, 0, 1, 8, 0, 0);
const UPTIME_BASE_SECONDS = 7_000_000;

const PROCESS_NAME: Record<string, string> = {
  app: 'node',
  postgres: 'postgres',
  mysql: 'mysqld',
  redis: 'redis-server',
  mongo: 'mongod',
  caddy: 'caddy',
  nginx: 'nginx',
  traefik: 'traefik',
  cloudflared: 'cloudflared',
};

function serverOnly(ctx: TerminalContext, command: string): Host | TerminalResult {
  const host = currentHost(ctx);
  if (host === null) {
    return failure(
      `bash: ${command}: command not found`,
      `This is your laptop, not one of the project's servers, so it has no ${command} for them. Pick a server in the host list above the prompt.`,
    );
  }
  return host;
}

const isResult = (value: Host | TerminalResult): value is TerminalResult => 'output' in value;

function plainServerOnly(ctx: TerminalContext, command: string): Host | TerminalResult {
  const host = serverOnly(ctx, command);
  if (isResult(host) || host.kind === 'server') return host;
  return failure(
    `bash: ${command}: command not found`,
    isCluster(host)
      ? `${host.name} is a Kubernetes cluster: the model does not track memory or disk per node, so ${command} is not available here. Use kubectl get pods to see what restarts.`
      : `${host.name} is managed by the provider and has no shell.`,
  );
}

/** `du` and `df -h` print sizes in binary units, rounded up, one decimal below ten. */
export function humanMb(mb: number): string {
  if (mb <= 0) return '0';
  const kb = mb * 1024;
  for (const [unit, size] of [
    ['G', 1024 * 1024],
    ['M', 1024],
    ['K', 1],
  ] as const) {
    if (kb >= size) {
      const value = kb / size;
      const rounded = Math.ceil(value * 10) / 10;
      return rounded < 10 ? `${rounded.toFixed(1)}${unit}` : `${String(Math.ceil(value))}${unit}`;
    }
  }
  return String(Math.ceil(kb * 1024));
}

/** `docker system df` uses decimal units with three significant digits. */
function dockerSize(gb: number): string {
  if (gb <= 0) return '0B';
  if (gb >= 1) return `${String(Number(gb.toPrecision(3)))}GB`;
  const mb = gb * MB_PER_GB;
  if (mb >= 1) return `${String(Number(mb.toPrecision(3)))}MB`;
  return `${String(Number((mb * 1024).toPrecision(3)))}kB`;
}

function mebibytes(mb: number): string {
  return mb >= MB_PER_GB ? `${(mb / MB_PER_GB).toFixed(2)}GiB` : `${mb.toFixed(1)}MiB`;
}

const processOf = (node: InfraNode): string =>
  PROCESS_NAME[node.kind === 'app' ? 'app' : node.engine] ?? 'main';

function preferActive(
  ctx: TerminalContext,
  containers: MemoryContainer[],
  name: string,
): MemoryContainer | undefined {
  const matches = containers.filter((c) => c.name === name || c.node.name === name);
  const active = ctx.project.graph.environments.find((e) => e.id === ctx.environmentId);
  return matches.find((c) => c.node.environmentId === active?.id) ?? matches[0];
}

const containerId = (name: string): string => hex(name, 64);

export function dockerStats(ctx: TerminalContext, host: Host, args: string[]): TerminalResult {
  const graph = ctx.project.graph;
  const memory = hostMemory(graph, host);
  const all = [...memory.containers, ...memory.sidecars];
  const wanted = args.filter((arg) => !arg.startsWith('-'));
  const serviceOf = (c: MemoryContainer): string =>
    'service' in c && typeof c.service === 'string' ? c.service : c.node.name;
  const shown =
    wanted.length === 0
      ? all
      : all.filter((c) => wanted.some((w) => w === c.name || w === serviceOf(c)));
  const rows = [
    ['CONTAINER ID', 'NAME', 'CPU %', 'MEM USAGE / LIMIT', 'MEM %', 'NET I/O', 'BLOCK I/O', 'PIDS'],
  ];
  for (const container of shown) {
    const id = containerId(container.name).slice(0, 12);
    if (container.killedBy !== null) {
      rows.push([id, container.name, '--', '0B / 0B', '--', '0B / 0B', '0B / 0B', '0']);
      continue;
    }
    const limit = container.limitMb ?? host.size.memoryMb;
    const seed = container.name;
    rows.push([
      id,
      container.name,
      `${((hash(`${seed}:cpu`) % 300) / 100).toFixed(2)}%`,
      `${mebibytes(container.usageMb)} / ${mebibytes(limit)}`,
      `${((container.usageMb / limit) * 100).toFixed(2)}%`,
      `${String(1 + (hash(`${seed}:rx`) % 900))}kB / ${String(1 + (hash(`${seed}:tx`) % 900))}kB`,
      `${String(hash(`${seed}:br`) % 90)}MB / ${String(hash(`${seed}:bw`) % 900)}kB`,
      String(4 + (hash(`${seed}:pids`) % 20)),
    ]);
  }
  const lines = [columns(rows)];
  if (!args.includes('--no-stream')) {
    lines.push(
      '# note: real docker stats keeps refreshing until Ctrl-C; this terminal prints one snapshot, like docker stats --no-stream.',
    );
  }
  return output(lines.join('\n'));
}

function mountsOf(graph: InfraGraph, container: MemoryContainer) {
  const { node } = container;
  if (node.kind !== 'database' || node.volume === null) return [];
  const environment = graph.environments.find((e) => e.id === node.environmentId);
  const name = `${environment?.name ?? node.environmentId}_${node.name}-data`;
  return [
    {
      Type: 'volume',
      Name: name,
      Source: `/var/lib/docker/volumes/${name}/_data`,
      Destination: DATA_PATH[node.engine],
      Driver: 'local',
      Mode: 'z',
      RW: true,
      Propagation: '',
    },
  ];
}

function inspectDocument(graph: InfraGraph, container: MemoryContainer): Record<string, unknown> {
  const { node } = container;
  const state = containerState(graph, node);
  const restarting = container.killedBy !== null || state.status === 'restarting';
  const id = containerId(container.name);
  const exitCode =
    container.killedBy !== null ? 137 : state.status === 'restarting' ? state.exitCode : 0;
  const logConfig =
    node.kind === 'app' && node.logging !== null
      ? {
          'max-size': `${String(node.logging.maxSizeMb)}m`,
          'max-file': String(node.logging.maxFiles),
        }
      : {};
  return {
    Id: id,
    Created: '2026-01-01T08:00:00.000000000Z',
    State: {
      Status: restarting ? 'restarting' : 'running',
      Running: true,
      Paused: false,
      Restarting: restarting,
      OOMKilled: container.killedBy !== null,
      Dead: false,
      Pid: restarting ? 0 : 2000 + (hash(container.name) % 30000),
      ExitCode: exitCode,
      Error: '',
      StartedAt: '2026-01-01T08:00:05.000000000Z',
      FinishedAt: restarting ? '2026-01-01T08:00:09.000000000Z' : '0001-01-01T00:00:00Z',
    },
    Name: `/${container.name}`,
    LogPath: `/var/lib/docker/containers/${id}/${id}-json.log`,
    HostConfig: {
      NanoCpus: node.kind === 'app' ? Math.round(node.resources.cpu * 1e9) : 0,
      Memory: container.limitMb === null ? 0 : container.limitMb * 1024 * 1024,
      RestartPolicy: { Name: 'unless-stopped', MaximumRetryCount: 0 },
      LogConfig: { Type: 'json-file', Config: logConfig },
    },
    Mounts: mountsOf(graph, container),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function renderValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

/** The subset of Go templates `docker inspect --format` needs: `{{.A.B}}` and `{{json .A.B}}`. */
function applyFormat(format: string, document: Record<string, unknown>): string | null {
  const missing: string[] = [];
  const text = format.replace(
    /\{\{\s*(json\s+)?\.([A-Za-z0-9_.]*)\s*\}\}/g,
    (_: string, json: string | undefined, path: string) => {
      let value: unknown = document;
      for (const key of path === '' ? [] : path.split('.')) {
        if (!isRecord(value) || !(key in value)) {
          missing.push(key);
          return '';
        }
        value = value[key];
      }
      return json === undefined ? renderValue(value) : JSON.stringify(value);
    },
  );
  return missing.length > 0 ? null : text;
}

export function dockerInspect(ctx: TerminalContext, host: Host, args: string[]): TerminalResult {
  const graph = ctx.project.graph;
  let format: string | null = null;
  const names: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    if (arg === '--format' || arg === '-f') format = args[(index += 1)] ?? '';
    else if (arg.startsWith('--format=')) format = arg.slice('--format='.length);
    else if (!arg.startsWith('-')) names.push(arg);
  }
  if (names.length === 0) {
    return failure(
      '"docker inspect" requires at least 1 argument.',
      'Usage: docker inspect [--format <template>] <container>. Container names come from docker ps.',
    );
  }
  const containers = hostMemory(graph, host).containers;
  const documents: Record<string, unknown>[] = [];
  const results: string[] = [];
  for (const name of names) {
    const found = preferActive(ctx, containers, name);
    if (found === undefined) {
      return failure(
        `Error response from daemon: No such object: ${name}`,
        `${host.name} runs no container called ${name}. docker ps lists what runs here.`,
      );
    }
    const document = inspectDocument(graph, found);
    documents.push(document);
    if (format !== null) {
      const text = applyFormat(format, document);
      if (text === null) {
        return failure(
          `template parsing error: template: :1:2: executing "" at <${format.replace(/^\{\{\s*(json\s+)?/, '').replace(/\s*\}\}$/, '')}>: map has no entry for key`,
          'docker inspect --format reads the same JSON docker inspect prints: follow the path through it, e.g. {{.State.OOMKilled}} or {{json .HostConfig.LogConfig}}.',
        );
      }
      results.push(text);
    }
  }
  return output(format === null ? JSON.stringify(documents, null, 4) : results.join('\n'));
}

function hostMemoryNodes(graph: InfraGraph, host: Host): InfraNode[] {
  const seen = new Map<string, InfraNode>();
  for (const container of hostMemory(graph, host).containers)
    seen.set(container.node.id, container.node);
  return [...seen.values()];
}

export function dockerSystemDf(
  ctx: TerminalContext,
  host: Host,
  volumeNames: string[],
): TerminalResult {
  const graph = ctx.project.graph;
  const memory = hostMemory(graph, host);
  const containers = [...memory.containers, ...memory.sidecars];
  const nodes = hostMemoryNodes(graph, host);
  const images = nodes.reduce((sum, node) => sum + imageGb(node), 0);
  const layer = nodes.reduce(
    (sum, node) => sum + (node.kind === 'database' && node.volume === null ? dataGb(node) : 0),
    0,
  );
  const volumes = nodes.filter((node) => node.kind === 'database' && node.volume !== null);
  const volumeGb = volumes.reduce((sum, node) => sum + dataGb(node), 0);
  const backupGb = nodes
    .filter(hasBackupVolume)
    .reduce((sum, node) => sum + localBackupGb(node), 0);
  const rows = [
    ['TYPE', 'TOTAL', 'ACTIVE', 'SIZE', 'RECLAIMABLE'],
    ['Images', String(nodes.length), String(nodes.length), dockerSize(images), '0B (0%)'],
    [
      'Containers',
      String(containers.length),
      String(containers.length),
      dockerSize(layer + containers.length * 0.00001),
      '0B (0%)',
    ],
    [
      'Local Volumes',
      String(volumeNames.length),
      String(volumeNames.length),
      dockerSize(volumeGb + backupGb),
      '0B (0%)',
    ],
    ['Build Cache', '0', '0', '0B', '0B'],
  ];
  return output(
    [
      columns(rows),
      '# note: the json-file logs of the containers live in /var/lib/docker/containers/<id>/<id>-json.log and docker system df does not count them. Look at them with du -sh /var/lib/docker/containers/*.',
    ].join('\n'),
  );
}

export function free(ctx: TerminalContext, args: string[]): TerminalResult {
  const host = plainServerOnly(ctx, 'free');
  if (isResult(host)) return host;
  const memory = hostMemory(ctx.project.graph, host);
  const total = memory.totalMb;
  const used = Math.min(total, memory.usedMb);
  const spare = total - used;
  const cache = Math.min(spare, Math.round(total * 0.1));
  const available = spare;
  const free = spare - cache;
  const unit = args.includes('-g') ? 1 / MB_PER_GB : args.includes('-m') ? 1 : MB_PER_GB;
  const scale = (mb: number): string => String(Math.round(mb * unit));
  const header = ['total', 'used', 'free', 'shared', 'buff/cache', 'available'];
  const memRow = [total, used, free, 1, cache, available].map(scale);
  const swapRow = ['0', '0', '0'];
  const widths = header.map((title, index) =>
    Math.max(title.length, (memRow[index] ?? '').length, (swapRow[index] ?? '').length),
  );
  const cell = (text: string, index: number): string => text.padStart((widths[index] ?? 0) + 1);
  return output(
    [
      `${' '.repeat(5)}${header.map((title, index) => cell(title, index)).join('')}`,
      `Mem: ${memRow.map((text, index) => cell(text, index)).join('')}`,
      `Swap:${swapRow.map((text, index) => cell(text, index)).join('')}`,
    ].join('\n'),
  );
}

export function dmesg(ctx: TerminalContext, args: string[]): TerminalResult {
  const host = serverOnly(ctx, 'dmesg');
  if (isResult(host)) return host;
  const containers = hostMemory(ctx.project.graph, host).containers.filter(
    (container) => container.killedBy !== null,
  );
  const human = args.includes('-T');
  const lines = containers.map((container, index) => {
    const seconds = UPTIME_BASE_SECONDS + 1000 * (index + 1) + (hash(container.name) % 900);
    const micro = String(hash(`${container.name}:us`) % 1_000_000).padStart(6, '0');
    const stamp = human
      ? `[${new Date(BOOT + seconds * 1000)
          .toUTCString()
          .replace(',', '')
          .replace(
            /^(\w+) (\d+) (\w+) (\d+) (\S+) GMT$/,
            (_, weekday: string, day: string, month: string, year: string, time: string) =>
              `${weekday} ${month} ${day.replace(/^0/, ' ')} ${time} ${year}`,
          )}]`
      : `[${String(seconds).padStart(5)}.${micro}]`;
    const anon = Math.round(container.usageMb * 1024);
    const totalVm = anon + 400_000 + (hash(`${container.name}:vm`) % 100_000);
    const prefix =
      container.killedBy === 'oom-limit' ? 'Memory cgroup out of memory' : 'Out of memory';
    return `${stamp} ${prefix}: Killed process ${String(1000 + (hash(`${container.name}:pid`) % 60000))} (${processOf(container.node)}) total-vm:${String(totalVm)}kB, anon-rss:${String(anon)}kB, file-rss:0kB, shmem-rss:0kB, UID:0 pgtables:${String(Math.round(anon / 500))}kB oom_score_adj:0`;
  });
  return output(lines.join('\n'));
}

export function df(ctx: TerminalContext): TerminalResult {
  const host = plainServerOnly(ctx, 'df');
  if (isResult(host)) return host;
  const disk = hostDisk(ctx.project.graph, host);
  const sizeMb = disk.sizeGb * MB_PER_GB;
  const usedMb = Math.min(disk.usedGb, disk.sizeGb) * MB_PER_GB;
  const percent = (used: number, size: number): string =>
    `${String(Math.ceil((used / size) * 100))}%`;
  const ramMb = host.size.memoryMb;
  const rows = [
    ['Filesystem', 'Size', 'Used', 'Avail', 'Use%', 'Mounted on'],
    [
      '/dev/sda1',
      humanMb(sizeMb),
      humanMb(usedMb),
      humanMb(sizeMb - usedMb),
      percent(usedMb, sizeMb),
      '/',
    ],
    ['tmpfs', humanMb(ramMb / 2), '0', humanMb(ramMb / 2), '0%', '/dev/shm'],
    ['tmpfs', humanMb(ramMb / 5), '1.1M', humanMb(ramMb / 5 - 1.1), '1%', '/run'],
    ['/dev/sda15', '105M', '6.1M', '99M', '6%', '/boot/efi'],
  ];
  return output(columns(rows));
}

interface DuEntry {
  path: string;
  mb: number;
}

const DOCKER_DIR = '/var/lib/docker';

function duTree(graph: InfraGraph, host: Host): DuEntry[] {
  const memory = hostMemory(graph, host);
  const nodes = hostMemoryNodes(graph, host);
  const entries: DuEntry[] = [];
  const environmentName = (node: InfraNode): string =>
    graph.environments.find((e) => e.id === node.environmentId)?.name ?? node.environmentId;
  for (const container of memory.containers) {
    const directory = `${DOCKER_DIR}/containers/${containerId(container.name)}`;
    const mb = logSizeMb(container.node);
    entries.push(
      { path: directory, mb },
      { path: `${directory}/${containerId(container.name)}-json.log`, mb },
    );
  }
  for (const node of nodes) {
    if (node.kind !== 'database') continue;
    if (node.volume !== null) {
      entries.push({
        path: `${DOCKER_DIR}/volumes/${environmentName(node)}_${node.name}-data`,
        mb: dataGb(node) * MB_PER_GB,
      });
    }
    if (hasBackupVolume(node)) {
      entries.push({
        path: `${DOCKER_DIR}/volumes/${environmentName(node)}_${node.name}-backups`,
        mb: localBackupGb(node) * MB_PER_GB,
      });
    }
    if (hasBackupSidecar(node) && node.backup?.destination === 'host-directory') {
      entries.push({
        path: `/var/backups/${environmentName(node)}-${node.name}`,
        mb: localBackupGb(node) * MB_PER_GB,
      });
    }
  }
  const sum = (prefix: string): number =>
    childrenOf(entries, prefix).reduce((total, e) => total + e.mb, 0);
  const layers =
    nodes.reduce(
      (total, node) =>
        total +
        imageGb(node) +
        (node.kind === 'database' && node.volume === null ? dataGb(node) : 0),
      0,
    ) * MB_PER_GB;
  entries.push(
    { path: `${DOCKER_DIR}/containers`, mb: sum(`${DOCKER_DIR}/containers`) },
    { path: `${DOCKER_DIR}/image`, mb: 0.01 },
    { path: `${DOCKER_DIR}/overlay2`, mb: layers },
    { path: `${DOCKER_DIR}/volumes`, mb: sum(`${DOCKER_DIR}/volumes`) },
  );
  entries.push({
    path: DOCKER_DIR,
    mb: ['containers', 'image', 'overlay2', 'volumes'].reduce(
      (total, name) => total + (entries.find((e) => e.path === `${DOCKER_DIR}/${name}`)?.mb ?? 0),
      0,
    ),
  });
  entries.push({ path: '/var/backups', mb: sum('/var/backups') });
  return entries;
}

const childrenOf = (entries: DuEntry[], directory: string): DuEntry[] =>
  entries.filter(
    (entry) =>
      entry.path.startsWith(`${directory}/`) &&
      !entry.path.slice(directory.length + 1).includes('/'),
  );

export function du(ctx: TerminalContext, args: string[]): TerminalResult {
  const host = plainServerOnly(ctx, 'du');
  if (isResult(host)) return host;
  const paths = args.filter((arg) => !arg.startsWith('-'));
  const entries = duTree(ctx.project.graph, host);
  const lines: string[] = [];
  const missing: string[] = [];
  for (const raw of paths.length === 0 ? ['.'] : paths) {
    const star = raw.endsWith('/*');
    const path = (star ? raw.slice(0, -2) : raw).replace(/\/+$/, '');
    const found = star ? childrenOf(entries, path) : entries.filter((e) => e.path === path);
    const exists = entries.some((entry) => entry.path === path);
    if (found.length === 0 && !(exists && star)) {
      missing.push(raw);
      continue;
    }
    for (const entry of found) lines.push(`${humanMb(entry.mb)}\t${entry.path}`);
  }
  if (missing.length > 0) {
    return failure(
      [
        ...lines,
        ...missing.map((path) => `du: cannot access '${path}': No such file or directory`),
      ].join('\n'),
      "The model knows Docker's directories (/var/lib/docker/*) and /var/backups/*; nothing else on the server has a size here.",
    );
  }
  return output(lines.join('\n'));
}
