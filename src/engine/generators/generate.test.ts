import { describe, expect, it } from 'vitest';
import { PROJECT_TEMPLATES } from '../../content/templates';
import { createCounterRandom } from '../counterRandom';
import type { LabProject } from '../model/types';
import { first, K8sLab } from '../testing';
import { localHostPort } from './compose';
import { dotenvValue } from './dotenv';
import { generateProject } from './generate';
import {
  awsProject,
  backupProject,
  awsTerraformProject,
  digitalOceanTerraformProject,
  eksTerraformProject,
  hetznerTerraformProject,
  crossServerProject,
  firewallProject,
  kubernetesProject,
  originTlsProject,
  poolProject,
  proxyProject,
  tunnelProject,
  twoEnvironmentsProject,
} from './testProjects';
import type { GeneratedFile, GeneratorOutput } from './types';

const NOW = new Date('2026-01-01T00:00:00.000Z');

const projects: { name: string; build: () => LabProject }[] = [
  ...PROJECT_TEMPLATES.map((template) => ({
    name: template.id,
    build: () => template.build(createCounterRandom(), NOW),
  })),
  { name: 'proxy-caddy', build: () => proxyProject('caddy') },
  { name: 'proxy-nginx', build: () => proxyProject('nginx') },
  { name: 'proxy-traefik', build: () => proxyProject('traefik') },
  {
    name: 'pool-caddy',
    build: () => poolProject('caddy', { policy: 'least-connections', healthChecks: 'active' }),
  },
  {
    name: 'pool-nginx',
    build: () => poolProject('nginx', { policy: 'ip-hash', healthChecks: 'passive' }),
  },
  {
    name: 'pool-traefik',
    build: () => poolProject('traefik', { policy: 'ip-hash', healthChecks: 'active' }),
  },
  { name: 'two-environments', build: twoEnvironmentsProject },
  { name: 'firewalls', build: firewallProject },
  { name: 'cross-server', build: () => crossServerProject().project },
  { name: 'tunnel', build: tunnelProject },
  { name: 'backups', build: backupProject },
  { name: 'origin-tls-caddy-internal', build: () => originTlsProject('caddy', 'internal') },
  { name: 'origin-tls-caddy-origin-ca', build: () => originTlsProject('caddy', 'origin-ca') },
  { name: 'origin-tls-nginx-origin-ca', build: () => originTlsProject('nginx', 'origin-ca') },
  { name: 'origin-tls-traefik-internal', build: () => originTlsProject('traefik', 'internal') },
  { name: 'aws', build: awsProject },
  { name: 'kubernetes', build: kubernetesProject },
  { name: 'terraform-hetzner', build: hetznerTerraformProject },
  { name: 'terraform-digitalocean', build: digitalOceanTerraformProject },
  { name: 'terraform-aws', build: awsTerraformProject },
  { name: 'terraform-eks', build: eksTerraformProject },
];

function fileAt(output: GeneratorOutput, path: string): GeneratedFile {
  const file = output.files.find((candidate) => candidate.path === path);
  if (file === undefined) throw new Error(`${path} was not generated`);
  return file;
}

function slice(file: GeneratedFile, from: number, to: number): string[] {
  return file.content.split('\n').slice(from - 1, to);
}

describe('generateProject snapshots', () => {
  for (const { name, build } of projects) {
    it(`writes every file of ${name}`, async () => {
      const output = generateProject(build());
      expect(output.files.map((file) => file.path)).toEqual(
        output.files.map((file) => file.path).sort(),
      );
      for (const file of output.files) {
        await expect(file.content).toMatchFileSnapshot(`./__snapshots__/${name}/${file.path}`);
      }
      await expect(output.notes.map((note) => note.message).join('\n')).toMatchFileSnapshot(
        `./__snapshots__/${name}/notes.txt`,
      );
    });

    it(`is deterministic for ${name}`, () => {
      expect(generateProject(build())).toEqual(generateProject(build()));
    });
  }
});

describe('database backups', () => {
  const backups = generateProject(backupProject());
  const dir = 'servers/hetzner/production';
  const compose = fileAt(backups, `${dir}/docker-compose.yml`);

  it('adds a sidecar per postgres with the env names each image documents', () => {
    expect(compose.content).toContain('image: prodrigestivill/postgres-backup-local:17');
    expect(compose.content).toContain('image: prodrigestivill/postgres-backup-local:16');
    expect(compose.content).not.toContain('eeshugerman');
    const archive = compose.content.slice(compose.content.indexOf('archive-backup:'));
    expect(archive).toContain('POSTGRES_DB: app');
    expect(archive).toContain('- archive-backups:/backups\n');
    expect(compose.content).toContain('- /var/backups/production-ledger:/backups');
    expect(compose.content).toContain('- orders-backups:/backups');
  });

  it('uploads off-site with rclone configured by env, copying and never syncing', () => {
    const offsite = compose.content.slice(compose.content.indexOf('archive-offsite:'));
    expect(offsite).toContain('image: rclone/rclone:1');
    for (const name of [
      'TYPE',
      'PROVIDER',
      'ACCESS_KEY_ID',
      'SECRET_ACCESS_KEY',
      'ENDPOINT',
      'REGION',
    ]) {
      expect(offsite).toContain(`RCLONE_CONFIG_OFFSITE_${name}:`);
    }
    expect(offsite).toContain('- archive-backups:/backups:ro');
    expect(offsite).toContain(
      'rclone copy --skip-links /backups offsite:production-archive-backups/archive',
    );
    expect(offsite).toContain(
      'rclone delete --min-age 30d offsite:production-archive-backups/archive',
    );
    expect(offsite).toContain('sleep 86400');
    expect(offsite).not.toContain('rclone sync');
    const readme = fileAt(backups, 'README.md').content;
    expect(readme).toContain('never `sync`');
  });

  it('sets the retention the model describes, down to the weekly and monthly copies', () => {
    const ledger = compose.content.slice(compose.content.indexOf('ledger-backup:'));
    expect(ledger).toContain('BACKUP_KEEP_DAYS: "2"');
    expect(ledger).toContain('BACKUP_KEEP_MINS: "2880"');
    expect(ledger).toContain('BACKUP_KEEP_WEEKS: "0"');
    expect(ledger).toContain('BACKUP_KEEP_MONTHS: "0"');
    const orders = compose.content.slice(
      compose.content.indexOf('orders-backup:'),
      compose.content.indexOf('ledger:'),
    );
    expect(orders).not.toContain('BACKUP_KEEP_MINS');
  });

  it('only generates sidecar images that are published', () => {
    const published = new Set([
      ...Array.from(
        { length: 10 },
        (_, index) => `prodrigestivill/postgres-backup-local:${String(10 + index)}`,
      ),
      'rclone/rclone:1',
    ]);
    for (let major = 10; major <= 19; major += 1) {
      for (const destination of ['named-volume', 'host-directory', 'object-storage'] as const) {
        const project = backupProject();
        for (const node of project.graph.nodes) {
          if (node.kind !== 'database' || node.engine !== 'postgres') continue;
          node.version = `${String(major)}.1`;
          node.backup = { schedule: 'hourly', destination, retentionDays: 3 };
        }
        const generated = fileAt(generateProject(project), `${dir}/docker-compose.yml`).content;
        const images = [...generated.matchAll(/image: ((?:prodrigestivill|rclone)\/\S+)/g)].map(
          (match) => match[1] ?? '',
        );
        expect(images.length).toBeGreaterThan(0);
        for (const image of images) expect(published).toContain(image);
      }
    }
  });

  it('keeps the sidecar secrets in .env, empty for the S3 keys', () => {
    const env = fileAt(backups, `${dir}/.env`).content;
    expect(env).toContain('ARCHIVE_S3_ACCESS_KEY_ID=\n');
    expect(env).toContain('ARCHIVE_S3_SECRET_ACCESS_KEY=\n');
  });

  it('writes no sidecar for redis and says so in the README', () => {
    expect(compose.content).not.toContain('cache-backup');
    const readme = fileAt(backups, 'README.md').content;
    expect(readme).toContain('only generated for postgres');
    expect(readme).toContain('docker compose exec -T orders psql -U app -d app');
    expect(readme).toContain(
      "docker compose exec -T archive-offsite sh -c 'rclone cat offsite:production-archive-backups/archive/last/",
    );
    expect(readme).toContain('| gunzip -c | docker compose exec -T archive psql -U app -d app');
    expect(readme).toContain('docker compose exec -T cache redis-cli --rdb - > dump.rdb');
  });

  it('points each service span at its own block, the sidecar after its database', () => {
    const orders = compose.spans.filter((span) => span.at.id === 'orders');
    expect(orders).toHaveLength(2);
    expect(compose.spans.filter((span) => span.at.id === 'archive')).toHaveLength(3);
    const lines = compose.content.split('\n');
    expect(lines[(orders[0]?.from ?? 0) - 1]).toBe('  orders:');
    expect(lines[(orders[1]?.from ?? 0) - 1]).toBe('  orders-backup:');
  });

  it('writes nothing for a project without backups', () => {
    expect(composeOfProxy()).not.toContain('-backup');
  });

  function composeOfProxy(): string {
    return fileAt(generateProject(proxyProject('caddy')), `${dir}/docker-compose.yml`).content;
  }
});

describe('logging', () => {
  const composeOf = (project: LabProject): string =>
    fileAt(generateProject(project), 'servers/hetzner/production/docker-compose.yml').content;

  it('writes json-file rotation for an app that has it and nothing for the others', () => {
    const project = proxyProject('caddy');
    expect(composeOf(project)).not.toContain('logging:');
    const api = project.graph.nodes.find((node) => node.name === 'api');
    if (api?.kind !== 'app') throw new Error('api expected');
    api.logging = { maxSizeMb: 10, maxFiles: 3 };
    const compose = composeOf(project);
    expect(compose).toContain(
      [
        '    logging:',
        '      driver: json-file',
        '      options:',
        '        max-size: "10m"',
        '        max-file: "3"',
      ].join('\n'),
    );
    expect(compose.match(/logging:/g)).toHaveLength(1);
  });
});

describe('structure', () => {
  it('puts each server and environment in its own directory', () => {
    const paths = generateProject(twoEnvironmentsProject()).files.map((file) => file.path);
    for (const environment of ['production', 'staging']) {
      expect(paths).toContain(`servers/hetzner/${environment}/docker-compose.yml`);
      expect(paths).toContain(`servers/hetzner/${environment}/docker-compose.local.yml`);
      expect(paths).toContain(`servers/hetzner/${environment}/.env`);
      expect(paths).toContain(`servers/hetzner/${environment}/edge/Caddyfile.local`);
    }
  });

  it('puts services without a server under undeployed/', () => {
    const template = first(PROJECT_TEMPLATES.filter((t) => t.id === 'node-postgres'));
    const paths = generateProject(template.build(createCounterRandom(), NOW)).files.map(
      (file) => file.path,
    );
    expect(paths).toContain('undeployed/production/docker-compose.yml');
    expect(paths.some((path) => path.startsWith('servers/'))).toBe(false);
  });

  it('writes the cloud firewall script only for providers that have one', () => {
    const paths = generateProject(firewallProject()).files.map((file) => file.path);
    expect(paths.filter((path) => path.endsWith('cloud-firewall.sh'))).toHaveLength(3);
    expect(paths.filter((path) => path.endsWith('ufw.sh'))).toHaveLength(4);
  });

  it('keeps secrets out of compose and in .env', () => {
    const output = generateProject(proxyProject('caddy'));
    const compose = fileAt(output, 'servers/hetzner/production/docker-compose.yml').content;
    const env = fileAt(output, 'servers/hetzner/production/.env').content;
    expect(compose).toContain('JWT_SECRET: ${API_JWT_SECRET}');
    expect(compose).not.toContain('secret');
    expect(env).toContain('API_JWT_SECRET=');
    expect(fileAt(output, '.gitignore').content).toContain('.env');
  });

  it('escapes a literal dollar for compose interpolation', () => {
    const output = generateProject(proxyProject('caddy'));
    expect(fileAt(output, 'servers/hetzner/production/docker-compose.yml').content).toContain(
      'PRICE: costs $$5',
    );
  });
});

describe('dotenvValue', () => {
  it('leaves plain values alone and single-quotes the rest', () => {
    expect(dotenvValue('abc123')).toBe('abc123');
    expect(dotenvValue('a b')).toBe("'a b'");
    expect(dotenvValue('p#ss')).toBe("'p#ss'");
    expect(dotenvValue("it's")).toBe("'it\\'s'");
    expect(dotenvValue('$x')).toBe("'$x'");
  });
});

describe('line spans', () => {
  const output = generateProject(
    first(PROJECT_TEMPLATES.filter((t) => t.id === 'fullstack')).build(createCounterRandom(), NOW),
  );
  it('covers exactly the service block in compose', () => {
    const compose = fileAt(output, 'servers/app-1/production/docker-compose.yml');
    expect(compose.spans).toHaveLength(5);
    const lines = compose.content.split('\n');
    const blocks = compose.spans.map((span) => slice(compose, span.from, span.to));
    const api = blocks.find((block) => block[0] === '  api:');
    expect(api).toBeDefined();
    expect(api?.[api.length - 1]).toBe('          memory: 512M');
    for (const span of compose.spans) {
      expect(lines[span.from - 1]).toMatch(/^ {2}\S+:$/);
      expect(lines[span.to]).toMatch(/^( {2}\S+:|\S+:)$/);
    }
  });

  it('marks the route lines of a target in the Caddyfile', () => {
    const caddy = fileAt(output, 'servers/app-1/production/caddy/Caddyfile');
    const routeBlocks = caddy.spans.map((span) => slice(caddy, span.from, span.to).join('\n'));
    expect(routeBlocks.some((block) => block.includes('reverse_proxy api:3000'))).toBe(true);
    expect(routeBlocks.some((block) => block.includes('reverse_proxy web:80'))).toBe(true);
  });

  it('marks the secret lines of a service in .env', () => {
    const env = fileAt(output, 'servers/app-1/production/.env');
    const api = env.spans.map((span) => slice(env, span.from, span.to));
    expect(api.some((lines) => lines.every((line) => line.startsWith('API_')))).toBe(true);
  });

  it('marks routers and services in the traefik dynamic file', () => {
    const traefik = generateProject(proxyProject('traefik'));
    const dynamic = fileAt(traefik, 'servers/hetzner/production/edge/dynamic.yml');
    expect(dynamic.spans).toHaveLength(6);
    expect(slice(dynamic, dynamic.spans[0]?.from ?? 0, dynamic.spans[0]?.to ?? 0)[0]).toMatch(
      /^ {4}\S+:$/,
    );
  });
});

describe('routes to other servers', () => {
  it('dials the public IP when it is reachable and keeps a marked placeholder when it is not', () => {
    const output = generateProject(crossServerProject().project);
    const caddy = fileAt(output, 'servers/hetzner/production/edge/Caddyfile').content;
    expect(caddy).toContain('reverse_proxy 203.0.113.3:3000');
    expect(caddy).toContain('# unreachable: see the audit\n\t\treverse_proxy hidden:3000');
    expect(output.notes.some((note) => note.message.includes('hidden'))).toBe(true);
  });
});

describe('local override ports', () => {
  it('moves published ports below 1024 up by 8000 and keeps the rest', () => {
    const output = generateProject(proxyProject('caddy'));
    const local = fileAt(output, 'servers/hetzner/production/docker-compose.local.yml').content;
    expect(local).toContain('"127.0.0.1:8080:80"');
    expect(local).toContain('"127.0.0.1:8443:443"');
    expect(local).not.toContain('"127.0.0.1:80:80"');
    const server = fileAt(output, 'servers/hetzner/production/docker-compose.yml').content;
    expect(server).toContain(':80:80"');
    expect(local).toContain('Host ports below 1024');
  });

  it('points the README curl lines at the remapped ports', () => {
    const readme = fileAt(generateProject(proxyProject('caddy')), 'README.md').content;
    expect(readme).toMatch(/curl -k https:\/\/\S+\.localhost:8443\//);
  });

  it('keeps ports from 1024 up unchanged', () => {
    expect(localHostPort(1024)).toBe(1024);
    expect(localHostPort(5432)).toBe(5432);
    expect(localHostPort(1023)).toBe(9023);
  });
});

describe('firewalls', () => {
  it('warns when ufw would lock SSH out', () => {
    const project = firewallProject();
    for (const host of project.graph.hosts) host.hostFirewall.inbound = [];
    const output = generateProject(project);
    expect(output.notes.filter((note) => note.message.includes('lock you out'))).toHaveLength(4);
  });

  it('lists Docker-published ports that ufw cannot filter', () => {
    const output = generateProject(proxyProject('caddy'));
    const ufw = fileAt(output, 'servers/hetzner/firewall/ufw.sh').content;
    expect(ufw).toContain('#   80/tcp (edge)');
  });
});

describe('load-balancing pools', () => {
  const contentOf = (output: GeneratorOutput, suffix: string): string => {
    const file = output.files.find((candidate) => candidate.path.endsWith(suffix));
    if (file === undefined) throw new Error(`${suffix} was not generated`);
    return file.content;
  };

  it('writes one Caddy reverse_proxy per pool with policy and active probes, and dynamic a for replicas', () => {
    const output = generateProject(
      poolProject('caddy', { policy: 'least-connections', healthChecks: 'active' }),
    );
    const caddyfile = contentOf(output, 'edge/Caddyfile');
    expect(caddyfile).toContain('reverse_proxy api:3000 api-2:3000 {');
    expect(caddyfile).toContain('lb_policy least_conn');
    expect(caddyfile).toContain('health_uri /health');
    expect(caddyfile).toContain('dynamic a admin 3000');
  });

  it('uses fail_duration for passive checks in Caddy', () => {
    const output = generateProject(
      poolProject('caddy', { policy: 'round-robin', healthChecks: 'passive' }),
    );
    expect(contentOf(output, 'edge/Caddyfile')).toContain('fail_duration 30s');
  });

  it('writes an nginx upstream block and flags active checks as nginx Plus', () => {
    const passive = generateProject(
      poolProject('nginx', { policy: 'ip-hash', healthChecks: 'passive' }),
    );
    const conf = contentOf(passive, 'edge/nginx.conf');
    expect(conf).toContain('upstream pool_1 {');
    expect(conf).toContain('ip_hash;');
    expect(conf).toContain('server api-2:3000 max_fails=3 fail_timeout=30s;');
    const active = generateProject(
      poolProject('nginx', { policy: 'round-robin', healthChecks: 'active' }),
    );
    expect(active.notes.some((note) => note.message.includes('nginx Plus'))).toBe(true);
  });

  it('writes Traefik servers, healthCheck and sticky cookies', () => {
    const output = generateProject(
      poolProject('traefik', { policy: 'ip-hash', healthChecks: 'active' }),
    );
    const dynamic = contentOf(output, 'edge/dynamic.yml');
    expect(dynamic).toContain('- url: http://api-2:3000');
    expect(dynamic).toContain('healthCheck:');
    expect(dynamic).toContain('sticky:');
  });

  it('tells the reader that compose has no rolling update or autoscaling', () => {
    const output = generateProject(
      poolProject('caddy', { policy: 'round-robin', healthChecks: 'none' }),
    );
    expect(contentOf(output, 'README.md')).toContain('no autoscaler and no rolling update');
    expect(contentOf(generateProject(proxyProject('caddy')), 'README.md')).toContain(
      'no autoscaler and no rolling update',
    );
  });
});

describe('kubernetes manifests', () => {
  const output = generateProject(kubernetesProject());
  const text = (out: GeneratorOutput, path: string): string => fileAt(out, path).content;
  const paths = output.files.map((file) => file.path);

  it('writes no compose files for services that run on the cluster', () => {
    expect(paths.some((path) => path.endsWith('docker-compose.yml'))).toBe(false);
    expect(paths).toContain('k8s/base/kustomization.yaml');
    expect(paths).toContain('k8s/overlays/production/kustomization.yaml');
    expect(paths).toContain('k8s/overlays/staging/kustomization.yaml');
  });

  it('keeps secret values out of the base and out of git', () => {
    expect(text(output, 'k8s/base/api/secret.yaml')).toContain('"${JWT_SECRET}"');
    expect(text(output, 'k8s/base/api/secret.yaml')).not.toContain('jwt-production');
    expect(text(output, 'k8s/overlays/production/api.env')).toContain('JWT_SECRET=jwt-production');
    expect(text(output, 'k8s/.gitignore')).toContain('overlays/*/*.env');
  });

  it('maps the healthcheck to probes and the autoscaling to an HPA that owns the replicas', () => {
    const deployment = text(output, 'k8s/base/api/deployment.yaml');
    expect(deployment).toContain('readinessProbe:');
    expect(deployment).toContain('livenessProbe:');
    expect(deployment).not.toContain('replicas:');
    expect(text(output, 'k8s/base/hpa-api.yaml')).toContain('averageUtilization: 70');
  });

  it('puts a database with a volume in a StatefulSet and points PGDATA below the mount', () => {
    const set = text(output, 'k8s/base/postgres/statefulset.yaml');
    expect(set).toContain('kind: StatefulSet');
    expect(set).toContain('volumeClaimTemplates:');
    expect(set).toContain('/var/lib/postgresql/data/pgdata');
  });

  it('writes the ingress controller as a NetworkPolicy namespace, not a pod selector', () => {
    const policy = text(output, 'k8s/base/networkpolicy-api-ingress.yaml');
    expect(policy).toContain('kubernetes.io/metadata.name: ingress-nginx');
  });

  it('names kube-system for the Traefik that k3s ships, and traefik for other clusters', () => {
    for (const [distribution, namespace] of [
      ['k3s', 'kube-system'],
      ['gke', 'traefik'],
    ] as const) {
      const project = kubernetesProject();
      const cluster = project.graph.hosts.find((host) => host.kubernetes !== null);
      if (cluster?.kubernetes == null) throw new Error('cluster expected');
      cluster.kubernetes.distribution = distribution;
      cluster.kubernetes.ingressController = 'traefik';
      const policy = text(generateProject(project), 'k8s/base/networkpolicy-api-ingress.yaml');
      expect(policy).toContain(`kubernetes.io/metadata.name: ${namespace}`);
    }
  });

  it('lets an overlay drop a field the base has instead of merging it back', () => {
    const staging = text(output, 'k8s/overlays/staging/kustomization.yaml');
    expect(staging).toContain('$patch: replace');
    expect(staging).toContain('$patch: delete');
    expect(staging).toContain('namespace: staging');
  });

  it('points the spans at the services the manifests came from', () => {
    const file = fileAt(output, 'k8s/base/api/deployment.yaml');
    expect(file.spans).toEqual([
      {
        at: { type: 'service', id: 'api' },
        from: 1,
        to: file.content.trimEnd().split('\n').length,
      },
    ]);
  });

  it('warns once about what the cluster still has to provide', () => {
    const messages = output.notes.map((note) => note.message);
    expect(messages.filter((message) => message.includes('cert-manager'))).toHaveLength(1);
    expect(text(output, 'k8s/README.md')).toContain('kubectl apply -k overlays/production');
  });

  it('writes the letsencrypt ClusterIssuer and the cert-manager install steps', () => {
    const issuer = fileAt(output, 'k8s/cluster/cluster-issuer.yaml');
    expect(issuer.content).toContain('kind: ClusterIssuer');
    expect(issuer.content).toContain('name: letsencrypt');
    expect(issuer.content).toContain('server: https://acme-v02.api.letsencrypt.org/directory');
    expect(issuer.content).toContain('ingressClassName: nginx');
    expect(issuer.content).toMatch(/email: admin@\S+/);
    expect(issuer.spans).toEqual([
      {
        at: { type: 'service', id: 'edge' },
        from: 1,
        to: issuer.content.trimEnd().split('\n').length,
      },
    ]);
    const readme = text(output, 'k8s/README.md');
    expect(readme).toMatch(
      /kubectl apply -f https:\/\/github\.com\/cert-manager\/cert-manager\/releases\/download\/v\d+\.\d+\.\d+\/cert-manager\.yaml/,
    );
    expect(readme).toContain('kubectl apply -f cluster/');
    expect(readme).toContain('admin@<your domain>');
  });

  it('uses the Traefik class, and writes no issuer without cert-manager', () => {
    const traefik = kubernetesProject();
    const cluster = traefik.graph.hosts.find((host) => host.kubernetes !== null);
    if (cluster?.kubernetes == null) throw new Error('cluster expected');
    cluster.kubernetes.ingressController = 'traefik';
    expect(text(generateProject(traefik), 'k8s/cluster/cluster-issuer.yaml')).toContain(
      'ingressClassName: traefik',
    );
    cluster.kubernetes.certManager = false;
    const bare = generateProject(traefik);
    expect(bare.files.some((file) => file.path.startsWith('k8s/cluster/'))).toBe(false);
    expect(text(bare, 'k8s/README.md')).not.toContain('cert-manager/releases');
    expect(bare.notes.map((note) => note.message)).toContainEqual(
      expect.stringContaining('has no cert-manager') as string,
    );
  });

  it('says in the README that a modelled backup is not generated for a cluster', () => {
    expect(text(output, 'k8s/README.md')).not.toContain('CronJob');
    const project = kubernetesProject();
    const db = project.graph.nodes.find((node) => node.id === 'postgres');
    if (db?.kind !== 'database') throw new Error('postgres expected');
    db.backup = { schedule: 'daily', destination: 'object-storage', retentionDays: 7 };
    const readme = text(generateProject(project), 'k8s/README.md');
    expect(readme).toContain('postgres has a backup in the model, but no backup is generated');
    expect(readme).toContain('CronJob');
  });
});

describe('terraform', () => {
  const lines = (file: GeneratedFile): string[] => file.content.split('\n');

  it('writes nothing for a project without servers or DNS', () => {
    const blank = first(PROJECT_TEMPLATES.filter((t) => t.id === 'blank'));
    const output = generateProject(blank.build(createCounterRandom(), NOW));
    expect(output.files.some((file) => file.path.startsWith('terraform/'))).toBe(false);
  });

  it('pins only the providers the project needs', () => {
    const hetzner = fileAt(generateProject(hetznerTerraformProject()), 'terraform/versions.tf');
    expect(hetzner.content).toContain('hetznercloud/hcloud');
    expect(hetzner.content).toContain('timohirt/hetznerdns');
    expect(hetzner.content).not.toContain('hashicorp/aws');
    const aws = fileAt(generateProject(awsTerraformProject()), 'terraform/versions.tf');
    expect(aws.content).not.toContain('hcloud');
  });

  it('keeps tokens as sensitive variables without values', () => {
    const output = generateProject(hetznerTerraformProject());
    const variables = fileAt(output, 'terraform/variables.tf').content;
    expect(variables).toMatch(/variable "hcloud_token" \{[^}]*sensitive\s+= true/);
    expect(variables).not.toContain('default');
    expect(fileAt(output, 'terraform/hetzner.tf').content).toContain('token = var.hcloud_token');
  });

  it('turns an sg: source into source_security_group_id', () => {
    const aws = fileAt(generateProject(awsTerraformProject()), 'terraform/aws.tf').content;
    expect(aws).toContain('source_security_group_id = aws_security_group.alb.id');
  });

  it('points DNS records at the resource instead of the documentation address', () => {
    const output = generateProject(proxyProject('caddy'));
    const dns = fileAt(output, 'terraform/dns.tf').content;
    expect(dns).toContain('content = hcloud_server.hetzner.ipv4_address');
    expect(dns).not.toContain('203.0.113');
    expect(fileAt(output, 'terraform/cloudflare.tf').content).toContain('ssl');
  });

  it('gives proxied records the automatic TTL', () => {
    const dns = fileAt(generateProject(proxyProject('caddy')), 'terraform/dns.tf').content;
    expect(dns).toMatch(/ttl\s+= 1\n\s+proxied\s+= true/);
  });

  it('escapes interpolation and quotes from the model', () => {
    const hetzner = fileAt(generateProject(hetznerTerraformProject()), 'terraform/hetzner.tf');
    expect(hetzner.content).toContain('"Range \\"quoted\\" $${x}"');
  });

  it('spans whole resource blocks and attributes them to hosts', () => {
    const file = fileAt(generateProject(hetznerTerraformProject()), 'terraform/hetzner.tf');
    expect(file.spans.some((span) => span.at.type === 'host')).toBe(true);
    for (const span of file.spans) {
      expect(lines(file)[span.from - 1]).toMatch(/^(resource|data) /);
      expect(lines(file)[span.to - 1]).toBe('}');
    }
  });

  it('describes managed Kubernetes as resources and the rest as comments', () => {
    const doks = fileAt(
      generateProject(digitalOceanTerraformProject()),
      'terraform/digitalocean.tf',
    ).content;
    expect(doks).toContain('resource "digitalocean_kubernetes_cluster"');
    expect(doks).toContain('digitalocean_kubernetes_node_pool');
    const eks = generateProject(eksTerraformProject());
    expect(fileAt(eks, 'terraform/aws.tf').content).toContain('resource "aws_eks_cluster"');
    expect(fileAt(eks, 'terraform/variables.tf').content).toContain('list(string)');
    const gke = generateProject({
      ...eksTerraformProject(),
      graph: new K8sLab({ distribution: 'gke' }).graph,
    });
    expect(fileAt(gke, 'terraform/unmanaged.tf').content).toContain('google_container_cluster');
    expect(gke.files.some((file) => file.path === 'terraform/aws.tf')).toBe(false);
  });

  it('keeps home servers as comments only', () => {
    const output = generateProject(firewallProject());
    expect(fileAt(output, 'terraform/unmanaged.tf').content).toContain('home server');
    expect(output.notes.some((note) => note.message.includes('Terraform does not manage it'))).toBe(
      true,
    );
  });

  it('notes the WAF and cache rules it cannot write', () => {
    const output = generateProject(originTlsProject('caddy', 'origin-ca'));
    expect(output.notes.some((note) => note.message.includes('WAF and cache rules'))).toBe(true);
  });
});
