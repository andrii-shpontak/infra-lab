import { fqdnOf } from '../graph/derived';
import { resolveNodeVariables } from '../variables/resolve';
import type { DatabaseNode, InfraGraph, ProxyNode } from '../model/types';
import {
  composeProjectName,
  dockerNetworksOf,
  publishesOf,
  RESERVED_NETWORK_NAMES,
  type Group,
} from './groups';
import { backupServiceName, localHostPort, offsiteBucket, offsiteServiceName } from './compose';
import { localHost } from './routes';
import type { GeneratorNote } from './types';

function fileTree(paths: string[]): string[] {
  const lines: string[] = [];
  const printed = new Set<string>();
  for (const path of [...paths].sort()) {
    const parts = path.split('/');
    parts.forEach((part, depth) => {
      const key = parts.slice(0, depth + 1).join('/');
      if (printed.has(key)) return;
      printed.add(key);
      lines.push(`${'  '.repeat(depth)}${part}${depth < parts.length - 1 ? '/' : ''}`);
    });
  }
  return lines;
}

function localUrl(proxy: ProxyNode, group: Group, host: string, prefix: string): string {
  const secure = proxy.engine !== 'nginx' && host !== '';
  const containerPort = secure ? 443 : 80;
  const published = publishesOf(proxy, group).find(
    (publish) => publish.containerPort === containerPort && publish.protocol === 'tcp',
  );
  const port = published === undefined ? containerPort : localHostPort(published.hostPort);
  const defaultPort = secure ? 443 : 80;
  const suffix = port === defaultPort ? '' : `:${String(port)}`;
  return `${secure ? 'https' : 'http'}://${host === '' ? 'localhost' : localHost(host)}${suffix}${prefix}`;
}

export type LocalCheck =
  { kind: 'http'; url: string; insecure: boolean } | { kind: 'tcp'; port: string };

/** What the README tells you to run against the local stack; verify.sh runs the same list. */
export function localChecks(group: Group): LocalCheck[] {
  const checks: LocalCheck[] = [];
  for (const node of group.nodes) {
    if (node.kind === 'proxy') {
      // A tunnel connector listens on nothing: its token comes from your Cloudflare account.
      if (node.engine === 'cloudflared') continue;
      for (const route of node.routes) {
        const secure = node.engine !== 'nginx' && route.host !== '';
        const prefix = route.pathPrefix.endsWith('/') ? route.pathPrefix : `${route.pathPrefix}/`;
        const url = localUrl(node, group, route.host, prefix);
        checks.push({ kind: 'http', url, insecure: secure });
      }
      continue;
    }
    for (const publish of publishesOf(node, group)) {
      if (publish.protocol !== 'tcp') continue;
      const port = String(localHostPort(publish.hostPort));
      checks.push(
        node.kind === 'database'
          ? { kind: 'tcp', port }
          : { kind: 'http', url: `http://127.0.0.1:${port}/`, insecure: false },
      );
    }
  }
  return checks;
}

function checkCommand(check: LocalCheck): string {
  return check.kind === 'tcp'
    ? `nc -vz 127.0.0.1 ${check.port}`
    : `curl ${check.insecure ? '-k ' : ''}${check.url}`;
}

function networksOf(group: Group): string[] {
  const names = new Set(
    group.nodes
      .flatMap((node) => dockerNetworksOf(node, group))
      .map((name) =>
        RESERVED_NETWORK_NAMES.includes(name) ? `${composeProjectName(group)}_${name}` : name,
      ),
  );
  return [...names].sort();
}

function usesRuntimeFeatures(graph: InfraGraph): boolean {
  return graph.nodes.some((node) => {
    if (node.kind === 'app') {
      return node.replicas > 1 || node.autoscaling !== null || node.release.strategy !== 'recreate';
    }
    if (node.kind !== 'proxy') return false;
    const keys = node.routes.map((route) => `${route.host}|${route.pathPrefix}`);
    return new Set(keys).size < keys.length;
  });
}

function dumpCommand(
  engine: Exclude<DatabaseNode['engine'], 'postgres'>,
  db: string,
  database: string,
): string {
  switch (engine) {
    case 'mysql':
      return `docker compose exec -T ${db} sh -c 'mysqldump -u root -p"$MYSQL_ROOT_PASSWORD" ${database}' > dump.sql`;
    case 'redis':
      return `docker compose exec -T ${db} redis-cli --rdb - > dump.rdb`;
    case 'mongo':
      return `docker compose exec -T ${db} mongodump --archive --gzip > dump.gz`;
  }
}

function backupLines(graph: InfraGraph, group: Group): string[] {
  const databases = group.nodes.filter(
    (node): node is DatabaseNode => node.kind === 'database' && node.backup !== null,
  );
  const out: string[] = [];
  for (const db of databases) {
    const backup = db.backup;
    if (backup === null) continue;
    out.push(`### ${db.name} (${group.dir})`, '');
    const value = (key: string, fallback: string): string =>
      resolveNodeVariables(graph, db.id).find((variable) => variable.key === key)?.value ??
      fallback;
    if (db.engine !== 'postgres') {
      out.push(
        `The model has a backup for ${db.name}, but a backup service is only generated for postgres. Dump ${db.engine} yourself, on a schedule, to somewhere off this server:`,
        '',
        '```sh',
        dumpCommand(db.engine, db.name, value('MYSQL_DATABASE', '<database>')),
        '```',
        '',
      );
      continue;
    }
    const user = value('POSTGRES_USER', 'postgres');
    const database = value('POSTGRES_DB', 'postgres');
    const sidecar = backupServiceName(db);
    const uploader = offsiteServiceName(db);
    const bucket = `${offsiteBucket(group, db)}/${db.name}`;
    const every = backup.schedule === 'hourly' ? 'every hour' : 'every day';
    const days = String(backup.retentionDays);
    if (backup.destination === 'object-storage') {
      out.push(
        `${sidecar} dumps ${db.name} ${every} into the named volume ${db.name}-backups, which keeps only ${backup.schedule === 'hourly' ? 'the last few hours' : 'the last two days'} as a staging area. ${uploader} copies the dumps to the bucket ${bucket} ${every} and deletes the copies older than ${days} days from it.`,
        '',
        'The uploader uses `rclone copy` and never `sync`: after `docker compose down -v` the local volume is empty, and `sync` would delete the off-site copies to match it. Create the bucket and fill in the S3 values in `.env` first. On a new server, start `' +
          uploader +
          '` before restoring.',
        '',
        'Restore the latest dump from the bucket:',
        '',
        '```sh',
        `docker compose exec -T ${uploader} sh -c 'rclone cat offsite:${bucket}/last/$(rclone lsf --files-only offsite:${bucket}/last | sort | tail -n 1)' | gunzip -c | docker compose exec -T ${db.name} psql -U ${user} -d ${database}`,
        '```',
        '',
      );
      continue;
    }
    const where =
      backup.destination === 'named-volume'
        ? `the named volume ${db.name}-backups, which \`docker compose down -v\` deletes together with the database`
        : `/var/backups/${group.environment.name}-${db.name} on the server, which survives \`down -v\` but not the loss of the server`;
    const copies =
      backup.schedule === 'hourly'
        ? `keeps every dump for ${days} days`
        : `keeps the newest dump of each of the last ${days} days`;
    out.push(
      `${sidecar} dumps ${db.name} ${every} and ${copies}; the image's weekly and monthly copies are switched off. The dumps are in ${where}.`,
      '',
      'Restore the latest dump:',
      '',
      '```sh',
    );
    const source =
      backup.destination === 'named-volume'
        ? `docker compose exec -T ${sidecar} zcat /backups/last/${database}-latest.sql.gz`
        : `gunzip -c /var/backups/${group.environment.name}-${db.name}/last/${database}-latest.sql.gz`;
    out.push(
      `${source} | docker compose exec -T ${db.name} psql -U ${user} -d ${database}`,
      '```',
      '',
    );
  }
  return out;
}

export function readmeFile(
  graph: InfraGraph,
  projectName: string,
  paths: string[],
  groups: Group[],
  notes: GeneratorNote[],
): string {
  const out: string[] = [];
  out.push(`# ${projectName}`, '');
  out.push(
    'Generated by Infra Lab from the model you designed. The files are real: you can run them on your laptop with Docker, or copy them to a server.',
    '',
  );
  out.push('## Files', '', '```', ...fileTree(paths), '```', '');

  out.push('## Run it locally', '');
  if (groups.length === 0) out.push('There are no services yet.', '');
  for (const group of groups) {
    out.push(`### ${group.dir}`, '');
    out.push(
      '```sh',
      `cd ${group.dir}`,
      'docker compose -f docker-compose.yml -f docker-compose.local.yml up',
      '```',
      '',
      'Or let `verify.sh` do all of it: it validates the configs with the real tools, starts the stack, runs the checks below and tears everything down again (`bash verify.sh` if the file is not executable).',
      '',
      '```sh',
      './verify.sh',
      '```',
      '',
    );
    const checks = localChecks(group);
    const networks = networksOf(group);
    out.push('In another terminal:', '', '```sh');
    for (const check of checks) out.push(checkCommand(check));
    out.push('docker compose ps');
    for (const network of networks) out.push(`docker network inspect ${network}`);
    out.push('```', '');
  }
  if (graph.hosts.length > 1) {
    out.push(
      'Services that call other servers by IP will not reach them locally: each server runs separately on your laptop.',
      '',
    );
  }

  out.push('## Deploy to the server', '');
  const deployed = groups.filter((group) => group.host !== null);
  if (deployed.length === 0) out.push('No service is placed on a server yet.', '');
  for (const host of graph.hosts) {
    const hostGroups = deployed.filter((group) => group.host?.id === host.id);
    if (hostGroups.length === 0 && !host.hostFirewall.enabled) continue;
    const address = host.publicIp ?? '<server-address>';
    out.push(`### ${host.name}`, '', '```sh');
    for (const group of hostGroups) {
      out.push(
        `scp -r servers/${host.name}/${group.environment.name} root@${address}:/opt/${group.environment.name}`,
        `ssh root@${address} 'cd /opt/${group.environment.name} && docker compose up -d'`,
      );
    }
    if (host.hostFirewall.enabled) {
      out.push(`ssh root@${address} 'sh -s' < servers/${host.name}/firewall/ufw.sh`);
    }
    out.push('```', '');
  }

  if (usesRuntimeFeatures(graph)) {
    out.push(
      '## Scaling and rolling updates',
      '',
      'Docker Compose runs the containers you list; it has no autoscaler and no rolling update. `docker compose up -d` recreates a changed service, which means downtime, and `deploy.replicas` only fixes the number of copies.',
      'Gradual rollouts, autoscaling and health-based routing belong to an orchestrator (Docker Swarm, Kubernetes, ECS) or to a helper such as `docker rollout`. The simulation in Infra Lab shows what those strategies would do; these files do not implement them.',
      '',
    );
  }

  const backups = groups.flatMap((group) => backupLines(graph, group));
  if (backups.length > 0) {
    out.push(
      '## Backups',
      '',
      'A backup you have never restored is a hope, not a backup: try the restore on a spare database regularly, and keep one copy off the server (3-2-1: three copies, two media, one off-site).',
      '',
      ...backups,
    );
  }

  out.push('## DNS records', '');
  if (graph.dnsZones.length === 0) out.push('The project has no DNS zones.', '');
  for (const zone of graph.dnsZones) {
    out.push(`### ${zone.domain} (${zone.provider})`, '');
    out.push('| Name | Type | Value | Proxied | TTL |', '| --- | --- | --- | --- | --- |');
    for (const record of zone.records) {
      out.push(
        `| ${fqdnOf(zone, record)} | ${record.type} | ${record.value} | ${record.proxied ? 'yes' : 'no'} | ${String(record.ttl)} |`,
      );
    }
    out.push('');
  }

  out.push('## Notes', '');
  if (notes.length === 0) out.push('Nothing to flag.', '');
  for (const note of notes) out.push(`- ${note.message}`);
  if (notes.length > 0) out.push('');
  return out.join('\n');
}
