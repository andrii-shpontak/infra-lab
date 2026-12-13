import type { Scalar } from 'yaml';
import { resolveNodeVariables } from '../variables/resolve';
import type {
  AppNode,
  DatabaseEngine,
  DatabaseNode,
  InfraGraph,
  InfraNode,
  PortPublish,
  ProxyNode,
} from '../model/types';
import type { TraceLocation } from '../reachability/types';
import {
  composeProjectName,
  dockerNetworksOf,
  envPrefix,
  publishesOf,
  RESERVED_NETWORK_NAMES,
  type Group,
} from './groups';
import type { GeneratorNote, LineSpan } from './types';
import { entrySpans, flowSeq, overrideSeq, quoted, reset, yamlLines } from './yamlOutput';

export const CLOUDFLARED_IMAGE = 'cloudflare/cloudflared:2025.1.0';

export const DATA_PATH: Record<DatabaseEngine, string> = {
  postgres: '/var/lib/postgresql/data',
  mysql: '/var/lib/mysql',
  redis: '/data',
  mongo: '/data/db',
};

export const DATABASE_IMAGE: Record<DatabaseEngine, string> = {
  postgres: 'postgres',
  mysql: 'mysql',
  redis: 'redis',
  mongo: 'mongo',
};

export interface EnvSecret {
  node: InfraNode;
  /** `API_JWT_SECRET`, as written in `.env` and referenced from compose. */
  name: string;
  value: string;
  /** Written above the entry, for values the user has to fetch from somewhere. */
  comment?: string;
}

export interface ComposeResult {
  compose: { content: string; spans: LineSpan[] };
  local: { content: string; spans: LineSpan[] };
  secrets: EnvSecret[];
}

const serviceAt = (node: InfraNode): TraceLocation => ({ type: 'service', id: node.id });

/** Ports below 1024 are privileged or already taken on a laptop, so the local override moves them up by 8000. */
export const localHostPort = (hostPort: number): number =>
  hostPort < 1024 ? hostPort + 8000 : hostPort;

const portString = (publish: PortPublish, hostAddress: string, hostPort: number): Scalar =>
  quoted(
    `${hostAddress}:${String(hostPort)}:${String(publish.containerPort)}${publish.protocol === 'udp' ? '/udp' : ''}`,
  );

/** Compose interpolates `$` in values, so a literal one is written as `$$`. */
const escapeDollar = (value: string): string => value.replaceAll('$', '$$$$');

function environmentOf(
  graph: InfraGraph,
  node: InfraNode,
  secrets: EnvSecret[],
  notes: GeneratorNote[],
): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const variable of resolveNodeVariables(graph, node.id)) {
    if (variable.builtin) continue;
    if (variable.problems.length > 0) {
      notes.push({
        message: `${node.name}.${variable.key} refers to something that does not resolve, so its value is exported as written.`,
        at: serviceAt(node),
      });
    }
    if (variable.secret) {
      const name = `${envPrefix(node.name)}_${variable.key}`;
      secrets.push({ node, name, value: variable.value });
      environment[variable.key] = `\${${name}}`;
    } else {
      environment[variable.key] = escapeDollar(variable.value);
    }
  }
  return environment;
}

function proxyService(proxy: ProxyNode): {
  image: string;
  volumes: string[];
  namedVolumes: string[];
} {
  const dir = `./${proxy.name}`;
  switch (proxy.engine) {
    case 'caddy':
      return {
        image: 'caddy:2-alpine',
        volumes: [
          `${dir}/Caddyfile:/etc/caddy/Caddyfile:ro`,
          `${proxy.name}-data:/data`,
          `${proxy.name}-config:/config`,
          ...(proxy.tls === 'origin-ca'
            ? [
                `${dir}/origin.pem:/etc/caddy/origin.pem:ro`,
                `${dir}/origin-key.pem:/etc/caddy/origin-key.pem:ro`,
              ]
            : []),
        ],
        namedVolumes: [`${proxy.name}-data`, `${proxy.name}-config`],
      };
    case 'nginx':
      return {
        image: 'nginx:1.27-alpine',
        volumes: [
          `${dir}/nginx.conf:/etc/nginx/nginx.conf:ro`,
          ...(proxy.tls === 'auto' ? ['/etc/letsencrypt:/etc/letsencrypt:ro'] : []),
          ...(proxy.tls === 'internal' || proxy.tls === 'origin-ca'
            ? [`${dir}/ssl:/etc/nginx/ssl:ro`]
            : []),
        ],
        namedVolumes: [],
      };
    case 'traefik':
      return {
        image: 'traefik:v3.3',
        volumes: [
          `${dir}/traefik.yml:/etc/traefik/traefik.yml:ro`,
          `${dir}/dynamic.yml:/etc/traefik/dynamic.yml:ro`,
          `${proxy.name}-letsencrypt:/letsencrypt`,
          ...(proxy.tls === 'origin-ca' ? [`${dir}/certs:/certs:ro`] : []),
        ],
        namedVolumes: [`${proxy.name}-letsencrypt`],
      };
    case 'cloudflared':
      return { image: CLOUDFLARED_IMAGE, volumes: [], namedVolumes: [] };
    case 'ingress':
      return { image: '', volumes: [], namedVolumes: [] };
  }
}

function localProxyVolumes(proxy: ProxyNode): Scalar[] {
  const dir = `./${proxy.name}`;
  const files: Record<ProxyNode['engine'], string[]> = {
    caddy: [`${dir}/Caddyfile.local:/etc/caddy/Caddyfile:ro`],
    nginx: [`${dir}/nginx.local.conf:/etc/nginx/nginx.conf:ro`],
    traefik: [
      `${dir}/traefik.yml:/etc/traefik/traefik.yml:ro`,
      `${dir}/dynamic.local.yml:/etc/traefik/dynamic.yml:ro`,
    ],
    cloudflared: [],
    ingress: [],
  };
  const named = proxyService(proxy).volumes.filter((volume) => !volume.startsWith('./'));
  return [...files[proxy.engine], ...named].map(quoted);
}

const BACKUP_IMAGE = 'prodrigestivill/postgres-backup-local';
const OFFSITE_IMAGE = 'rclone/rclone:1';

/**
 * With an off-site copy the local volume is only a staging area for the uploader, so it keeps a few
 * hours of hourly dumps instead of the whole retention window.
 */
export const OFFSITE_STAGING_MINS = 360;

/** Only postgres has a sidecar; other engines get a README line with their dump command. */
export const hasBackupSidecar = (node: InfraNode): boolean =>
  node.kind === 'database' && node.engine === 'postgres' && node.backup !== null;

/** The dumps go to a named volume, also when the off-site uploader reads them from there. */
export const hasBackupVolume = (node: InfraNode): boolean =>
  hasBackupSidecar(node) &&
  node.kind === 'database' &&
  node.backup?.destination !== 'host-directory';

export const hasOffsiteUploader = (node: InfraNode): boolean =>
  hasBackupSidecar(node) &&
  node.kind === 'database' &&
  node.backup?.destination === 'object-storage';

export const backupServiceName = (db: DatabaseNode): string => `${db.name}-backup`;

export const offsiteServiceName = (db: DatabaseNode): string => `${db.name}-offsite`;

export const offsiteBucket = (group: Group, db: DatabaseNode): string =>
  `${group.environment.name}-${db.name}-backups`;

/** The sidecar reads the same variables as the database, so a rotated password reaches both. */
function backupServices(
  db: DatabaseNode,
  group: Group,
  environment: Record<string, string>,
  networkNames: string[],
  secrets: EnvSecret[],
): { services: Record<string, Record<string, unknown>>; volume: string | null } {
  const backup = db.backup;
  if (backup === null) throw new Error(`${db.name} has no backup`);
  const major = db.version.split('.')[0] ?? db.version;
  const hourly = backup.schedule === 'hourly';
  const offsite = backup.destination === 'object-storage';
  const days = backup.retentionDays;
  // The image keeps 4 weekly and 6 monthly copies unless told otherwise; 0 leaves only the day or two the hard links overlap.
  const keep: Record<string, unknown> = {
    BACKUP_KEEP_DAYS: quoted(String(offsite ? 1 : days)),
    BACKUP_KEEP_WEEKS: quoted('0'),
    BACKUP_KEEP_MONTHS: quoted('0'),
  };
  if (hourly)
    keep['BACKUP_KEEP_MINS'] = quoted(String(offsite ? OFFSITE_STAGING_MINS : days * 1440));
  const service: Record<string, unknown> = {
    image: `${BACKUP_IMAGE}:${major}`,
    restart: 'unless-stopped',
    environment: {
      SCHEDULE: hourly ? '@hourly' : '@daily',
      ...keep,
      POSTGRES_HOST: db.name,
      POSTGRES_USER: environment['POSTGRES_USER'] ?? 'postgres',
      POSTGRES_PASSWORD: environment['POSTGRES_PASSWORD'] ?? '',
      POSTGRES_DB: environment['POSTGRES_DB'] ?? 'postgres',
    },
  };
  const volume = backup.destination === 'host-directory' ? null : `${db.name}-backups`;
  service['volumes'] = [
    volume === null
      ? `/var/backups/${group.environment.name}-${db.name}:/backups`
      : `${volume}:/backups`,
  ];
  service['depends_on'] = [db.name];
  // A copy: sharing the array would make the YAML writer emit anchors and aliases.
  if (networkNames.length > 0) service['networks'] = [...networkNames];
  const services = { [backupServiceName(db)]: service };
  if (!offsite) return { services, volume };

  const prefix = envPrefix(db.name);
  secrets.push(
    {
      node: db,
      name: `${prefix}_S3_PROVIDER`,
      value: 'AWS',
      comment:
        'rclone S3 provider: AWS, Cloudflare (R2), Minio, or Other for Hetzner and other S3-compatible storage.',
    },
    {
      node: db,
      name: `${prefix}_S3_ENDPOINT`,
      value: '',
      comment: 'Backup bucket endpoint: leave empty for AWS S3, set it for Hetzner, R2 or MinIO.',
    },
    {
      node: db,
      name: `${prefix}_S3_ACCESS_KEY_ID`,
      value: '',
      comment: 'Access key of an account that may only write to the backup bucket.',
    },
    { node: db, name: `${prefix}_S3_SECRET_ACCESS_KEY`, value: '' },
  );
  const target = `offsite:${offsiteBucket(group, db)}/${db.name}`;
  const uploader: Record<string, unknown> = {
    image: OFFSITE_IMAGE,
    restart: 'unless-stopped',
    entrypoint: ['/bin/sh', '-c'],
    // One argument: compose would split a plain string into words and `sh -c` would run only the first.
    command: [
      `while true; do rclone copy --skip-links /backups ${target} && rclone delete --min-age ${String(days)}d ${target}; sleep ${hourly ? '3600' : '86400'}; done`,
    ],
    environment: {
      RCLONE_CONFIG_OFFSITE_TYPE: 's3',
      RCLONE_CONFIG_OFFSITE_PROVIDER: `\${${prefix}_S3_PROVIDER}`,
      RCLONE_CONFIG_OFFSITE_ACCESS_KEY_ID: `\${${prefix}_S3_ACCESS_KEY_ID}`,
      RCLONE_CONFIG_OFFSITE_SECRET_ACCESS_KEY: `\${${prefix}_S3_SECRET_ACCESS_KEY}`,
      RCLONE_CONFIG_OFFSITE_ENDPOINT: `\${${prefix}_S3_ENDPOINT}`,
      RCLONE_CONFIG_OFFSITE_REGION: 'eu-central-1',
    },
    volumes: [`${db.name}-backups:/backups:ro`],
    depends_on: [backupServiceName(db)],
  };
  if (networkNames.length > 0) uploader['networks'] = [...networkNames];
  services[offsiteServiceName(db)] = uploader;
  return { services, volume };
}

function appService(app: AppNode, notes: GeneratorNote[]): Record<string, unknown> {
  const service: Record<string, unknown> = {};
  if (app.source.type === 'image') {
    service['image'] = app.source.image;
  } else {
    service['build'] = { context: `./${app.name}`, dockerfile: app.source.dockerfile };
    notes.push({
      message: `${app.name} builds from ${app.source.repo}: clone it into ./${app.name} before running.`,
      at: serviceAt(app),
    });
  }
  return service;
}

function composeServices(
  graph: InfraGraph,
  group: Group,
  secrets: EnvSecret[],
  notes: GeneratorNote[],
): { services: Record<string, unknown>; networks: Set<string>; volumes: Set<string> } {
  const services: Record<string, unknown> = {};
  const networks = new Set<string>();
  const volumes = new Set<string>();

  for (const node of group.nodes) {
    let service: Record<string, unknown> = {};
    const named: string[] = [];
    if (node.kind === 'app') {
      service = appService(node, notes);
      if (node.startCommand !== null) service['command'] = node.startCommand;
    } else if (node.kind === 'database') {
      service['image'] = `${DATABASE_IMAGE[node.engine]}:${node.version}`;
    } else {
      service['image'] = proxyService(node).image;
      if (node.engine === 'cloudflared') service['command'] = 'tunnel --no-autoupdate run';
    }
    service['restart'] = 'unless-stopped';

    const environment = environmentOf(graph, node, secrets, notes);
    if (node.kind === 'proxy' && node.engine === 'cloudflared') {
      const taken = secrets.some((secret) => secret.name === 'CLOUDFLARED_TUNNEL_TOKEN');
      const name = taken ? `${envPrefix(node.name)}_TUNNEL_TOKEN` : 'CLOUDFLARED_TUNNEL_TOKEN';
      secrets.push({
        node,
        name,
        value: '',
        comment: 'Create the tunnel in Zero Trust > Networks > Tunnels and paste its token here.',
      });
      environment['TUNNEL_TOKEN'] = `\${${name}}`;
    }
    if (Object.keys(environment).length > 0) service['environment'] = environment;

    const ports = publishesOf(node, group).map((publish) =>
      portString(publish, publish.hostAddress, publish.hostPort),
    );
    if (ports.length > 0) service['ports'] = ports;

    const mounts: string[] = [];
    if (node.kind === 'database' && node.volume !== null) {
      mounts.push(`${node.name}-data:${DATA_PATH[node.engine]}`);
      named.push(`${node.name}-data`);
    }
    if (node.kind === 'proxy') {
      const proxy = proxyService(node);
      mounts.push(...proxy.volumes);
      named.push(...proxy.namedVolumes);
    }
    if (mounts.length > 0) service['volumes'] = mounts;
    for (const volume of named) volumes.add(volume);

    const networkNames = dockerNetworksOf(node, group);
    if (networkNames.length > 0) service['networks'] = networkNames;
    for (const name of networkNames) networks.add(name);

    if (node.kind === 'app') {
      const port = node.listen[0]?.port;
      if (node.healthcheck !== null && port !== undefined) {
        service['healthcheck'] = {
          test: flowSeq([
            'CMD-SHELL',
            `wget -qO- http://127.0.0.1:${String(port)}${node.healthcheck.path} || exit 1`,
          ]),
          interval: `${String(node.healthcheck.intervalSec)}s`,
        };
      }
      const deploy: Record<string, unknown> = {};
      if (node.replicas > 1) deploy['replicas'] = node.replicas;
      deploy['resources'] = {
        limits: {
          cpus: quoted(String(node.resources.cpu)),
          memory: `${String(node.resources.memoryMb)}M`,
        },
      };
      service['deploy'] = deploy;
      if (node.logging !== null) {
        service['logging'] = {
          driver: 'json-file',
          options: {
            'max-size': quoted(`${String(node.logging.maxSizeMb)}m`),
            'max-file': quoted(String(node.logging.maxFiles)),
          },
        };
      }
    }
    services[node.name] = service;
    if (node.kind === 'database' && hasBackupSidecar(node)) {
      const sidecar = backupServices(node, group, environment, networkNames, secrets);
      Object.assign(services, sidecar.services);
      if (sidecar.volume !== null) volumes.add(sidecar.volume);
    }
  }
  return { services, networks, volumes };
}

function localServices(group: Group): Record<string, unknown> {
  const services: Record<string, unknown> = {};
  for (const node of group.nodes) {
    const service: Record<string, unknown> = {};
    if (node.kind === 'app') {
      service['image'] = 'traefik/whoami';
      service['build'] = reset();
      service['command'] = reset();
      service['healthcheck'] = { disable: true };
      service['environment'] = {
        WHOAMI_PORT_NUMBER: String(node.listen[0]?.port ?? 80),
      };
    }
    const ports = publishesOf(node, group);
    if (ports.length > 0) {
      service['ports'] = overrideSeq(
        ports.map((p) => portString(p, '127.0.0.1', localHostPort(p.hostPort))),
      );
    }
    if (node.kind === 'proxy' && node.engine !== 'cloudflared') {
      service['volumes'] = overrideSeq(localProxyVolumes(node));
    }
    if (Object.keys(service).length > 0) services[node.name] = service;
  }
  return services;
}

function spansFor(lines: string[], nodes: InfraNode[], withBackups: boolean): LineSpan[] {
  const parent = lines.findIndex((line) => line === 'services:');
  if (parent === -1) return [];
  // The sidecar is a second entry under the same node, and spans are matched by order.
  const locations = nodes.flatMap((node) =>
    withBackups && hasBackupSidecar(node)
      ? [serviceAt(node), serviceAt(node), ...(hasOffsiteUploader(node) ? [serviceAt(node)] : [])]
      : [serviceAt(node)],
  );
  return entrySpans(lines, parent, locations, 0);
}

export function composeFiles(
  graph: InfraGraph,
  group: Group,
  notes: GeneratorNote[],
): ComposeResult {
  const secrets: EnvSecret[] = [];
  const { services, networks, volumes } = composeServices(graph, group, secrets, notes);
  const projectName = composeProjectName(group);
  const document: Record<string, unknown> = {
    name: projectName,
    services,
  };
  const networkDefs: Record<string, unknown> = {};
  for (const name of [...networks].sort()) {
    if (RESERVED_NETWORK_NAMES.includes(name)) {
      networkDefs[name] = {};
      notes.push({
        message: `Docker reserves the network name "${name}", so compose creates it as ${projectName}_${name} and it is not shared with other compose projects.`,
        at: group.host === null ? null : { type: 'host', id: group.host.id },
      });
    } else {
      networkDefs[name] = { name };
    }
  }
  if (networks.size > 0) document['networks'] = networkDefs;
  if (volumes.size > 0) {
    document['volumes'] = Object.fromEntries([...volumes].sort().map((name) => [name, {}]));
  }
  const lines = yamlLines(document);

  const localDefs = localServices(group);
  const localNodes = group.nodes.filter((node) => node.name in localDefs);
  const localHeader = [
    '# Local override: run this server setup on your laptop.',
    '#   docker compose -f docker-compose.yml -f docker-compose.local.yml up',
    '# - Apps become traefik/whoami, which answers with the request headers it received,',
    '#   so you can see what the proxy passed on (Host, X-Forwarded-For).',
    '# - Ports bind to 127.0.0.1: the private IPs of the real server do not exist here.',
    '# - Host ports below 1024 are moved up by 8000 (80 -> 8080, 443 -> 8443): they are often',
    '#   taken or privileged on a laptop.',
    '# - Proxies mount the *.local config that uses <host>.localhost names.',
  ];
  const localLines = [...localHeader, ...yamlLines({ services: localDefs })];

  return {
    compose: {
      content: `${lines.join('\n')}\n`,
      spans: spansFor(lines, group.nodes, true),
    },
    local: {
      content: `${localLines.join('\n')}\n`,
      spans: spansFor(localLines, localNodes, false),
    },
    secrets,
  };
}
