import { fqdnOf } from '../graph/derived';
import type { LabProject, ProxyNode } from '../model/types';
import { awsVpcDoc } from './awsDoc';
import { cloudflareDoc } from './cloudflareDoc';
import { composeFiles } from './compose';
import { dotenvFile } from './dotenv';
import { cloudFirewallScript, ufwScript } from './firewall';
import { buildGroups, type Group } from './groups';
import {
  balancingNotes,
  caddyfile,
  cloudflaredConfig,
  nginxConf,
  traefikDynamic,
  traefikStatic,
  type ConfigFile,
} from './proxyConfigs';
import { kubernetesFiles } from './kubernetes';
import { readmeFile } from './readme';
import { terraformFiles } from './terraform';
import { verifyScript } from './verify';
import { resolveRoutes } from './routes';
import type { GeneratedFile, GeneratorNote, GeneratorOutput } from './types';

function proxyFiles(
  project: LabProject,
  group: Group,
  notes: GeneratorNote[],
): { dir: string; file: ConfigFile }[] {
  const result: { dir: string; file: ConfigFile }[] = [];
  for (const node of group.nodes) {
    if (node.kind !== 'proxy') continue;
    const routes = resolveRoutes(project.graph, group, node, notes);
    notes.push(...balancingNotes(node, routes));
    notes.push(...tlsNotes(node), ...tunnelNotes(project, node));
    const files: ConfigFile[] =
      node.engine === 'caddy'
        ? [caddyfile(node, routes, false), caddyfile(node, routes, true)]
        : node.engine === 'nginx'
          ? [nginxConf(node, routes, false), nginxConf(node, routes, true)]
          : node.engine === 'traefik'
            ? [
                traefikStatic(node),
                traefikDynamic(node, routes, false),
                traefikDynamic(node, routes, true),
              ]
            : [cloudflaredConfig(node, routes)];
    for (const file of files) result.push({ dir: `${group.dir}/${node.name}`, file });
  }
  return result;
}

const noteAt = (node: ProxyNode): GeneratorNote['at'] => ({ type: 'service', id: node.id });

/** The certificate files the generated config points at are secrets or come from outside, so the user has to bring them. */
function tlsNotes(node: ProxyNode): GeneratorNote[] {
  if (node.engine === 'cloudflared' || node.routes.length === 0) return [];
  const dir = node.name;
  const messages: string[] = [];
  if (node.tls === 'origin-ca') {
    const where =
      node.engine === 'nginx'
        ? `${dir}/ssl/origin.pem and origin-key.pem`
        : node.engine === 'traefik'
          ? `${dir}/certs/origin.pem and origin-key.pem`
          : `${dir}/origin.pem and origin-key.pem`;
    messages.push(
      `${node.name} serves a Cloudflare Origin CA certificate: create one in Cloudflare (SSL/TLS > Origin Server > Create Certificate) and save the certificate and private key as ${where} next to the compose file. Only Cloudflare trusts it, so direct visitors see a certificate warning.`,
    );
  } else if (node.tls === 'internal' && node.engine === 'nginx') {
    messages.push(
      `${node.name} serves a self-signed certificate: create ${dir}/ssl/selfsigned.pem and selfsigned-key.pem with openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj /CN=localhost -keyout selfsigned-key.pem -out selfsigned.pem.`,
    );
  } else if (node.tls === 'auto' && node.engine === 'nginx') {
    messages.push(
      `${node.name} expects Let's Encrypt certificates under /etc/letsencrypt on the server: nginx cannot request them itself, so run certbot first (certbot certonly --standalone -d <host>).`,
    );
  } else if (node.tls === 'internal' && node.engine === 'caddy') {
    messages.push(
      `${node.name} signs its certificates with Caddy's own CA (tls internal): no browser trusts it, which Cloudflare Full accepts and Full (strict) rejects with Error 526.`,
    );
  } else if (node.tls === 'off' && node.engine === 'caddy') {
    messages.push(
      `${node.name} serves plain HTTP only (http:// sites): a Cloudflare zone in Full or Full (strict) mode gets Error 525 on port 443.`,
    );
  }
  return messages.map((message) => ({ message, at: noteAt(node) }));
}

function tunnelNotes(project: LabProject, node: ProxyNode): GeneratorNote[] {
  if (node.engine !== 'cloudflared') return [];
  const records = project.graph.dnsZones.flatMap((zone) =>
    zone.records
      .filter((record) => record.value === `${node.id}.cfargotunnel.com`)
      .map((record) => fqdnOf(zone, record)),
  );
  const names = records.length === 0 ? 'your hostnames' : records.join(', ');
  return [
    {
      message: `${node.name} is a Cloudflare Tunnel connector: create the tunnel in Zero Trust > Networks > Tunnels, put its token into .env as CLOUDFLARED_TUNNEL_TOKEN, and add ${names} as public hostnames there (config.yml is the same ingress as text). The matching DNS record is a proxied CNAME to <tunnel id>.cfargotunnel.com. The connector dials out, so the server needs no inbound port.`,
      at: noteAt(node),
    },
  ];
}

function dnsNotes(project: LabProject): GeneratorNote[] {
  const notes: GeneratorNote[] = [];
  for (const zone of project.graph.dnsZones) {
    const names = zone.records.map((record) => fqdnOf(zone, record));
    for (const record of zone.records) {
      const at = { type: 'dnsZone', id: zone.id } as const;
      const fqdn = fqdnOf(zone, record);
      if (record.proxied) {
        notes.push({
          message: `${fqdn} is proxied by Cloudflare: turn the proxy on in the Cloudflare dashboard, the generated files do not configure it.`,
          at,
        });
      }
      if (record.type === 'CNAME' && !names.includes(record.value)) {
        notes.push({
          message: `${fqdn} is a CNAME to ${record.value}, which is outside this project: create the record at your DNS provider.`,
          at,
        });
      }
    }
  }
  return notes;
}

export function generateProject(project: LabProject): GeneratorOutput {
  const { graph } = project;
  const notes: GeneratorNote[] = [];
  const files: GeneratedFile[] = [];
  const groups = buildGroups(graph);

  for (const group of groups) {
    const common = {
      hostId: group.host?.id ?? null,
      environmentId: group.environment.id,
    };
    const composed = composeFiles(graph, group, notes);
    files.push(
      {
        path: `${group.dir}/docker-compose.yml`,
        language: 'yaml',
        content: composed.compose.content,
        spans: composed.compose.spans,
        ...common,
      },
      {
        path: `${group.dir}/docker-compose.local.yml`,
        language: 'yaml',
        content: composed.local.content,
        spans: composed.local.spans,
        ...common,
      },
    );
    files.push({
      path: `${group.dir}/verify.sh`,
      language: 'shell',
      content: verifyScript(group),
      spans: [],
      ...common,
    });
    if (composed.secrets.length > 0) {
      const env = dotenvFile(group, composed.secrets);
      files.push({
        path: `${group.dir}/.env`,
        language: 'dotenv',
        content: env.content,
        spans: env.spans,
        ...common,
      });
    }
    for (const { dir, file } of proxyFiles(project, group, notes)) {
      files.push({
        path: `${dir}/${file.name}`,
        language: file.language,
        content: file.content,
        spans: file.spans,
        ...common,
      });
    }
  }

  for (const host of graph.hosts) {
    const common = { hostId: host.id, environmentId: null, spans: [] };
    if (host.hostFirewall.enabled && host.kind === 'server') {
      files.push({
        path: `servers/${host.name}/firewall/ufw.sh`,
        language: 'shell',
        content: ufwScript(graph, host, notes),
        ...common,
      });
    }
    if (host.cloudFirewall.enabled && host.provider !== 'home') {
      files.push({
        path: `servers/${host.name}/firewall/cloud-firewall.sh`,
        language: 'shell',
        content: cloudFirewallScript(host),
        ...common,
      });
    }
  }

  files.push(...kubernetesFiles(graph, notes));
  files.push(...terraformFiles(graph, notes));

  notes.push(...dnsNotes(project));

  for (const zone of graph.dnsZones) {
    if (zone.cloudflare === null) continue;
    files.push({
      path: `dns/${zone.domain}/cloudflare.md`,
      language: 'markdown',
      content: cloudflareDoc(zone, graph),
      spans: [],
      hostId: null,
      environmentId: null,
    });
  }
  for (const network of graph.networks) {
    if (network.kind !== 'vpc' || network.provider !== 'aws' || network.subnets.length === 0) {
      continue;
    }
    files.push({
      path: `aws/${network.name}.md`,
      language: 'markdown',
      content: awsVpcDoc(graph, network),
      spans: [],
      hostId: null,
      environmentId: null,
    });
  }
  for (const host of graph.hosts) {
    if (host.kind !== 'managed-database') continue;
    const database = graph.nodes.find((node) => node.placement?.hostId === host.id);
    notes.push({
      message: `${database?.name ?? 'The database'} runs on RDS (${host.name}), so it is not in any compose file. Clients connect to ${host.endpoint ?? 'its endpoint'}, which is what the HOST variable of the database resolves to.`,
      at: { type: 'host', id: host.id },
    });
  }

  files.push({
    path: '.gitignore',
    language: 'shell',
    content: '.env\n**/.env\n',
    spans: [],
    hostId: null,
    environmentId: null,
  });
  const paths = [...files.map((file) => file.path), 'README.md'];
  files.push({
    path: 'README.md',
    language: 'markdown',
    content: readmeFile(graph, project.name, paths, groups, notes),
    spans: [],
    hostId: null,
    environmentId: null,
  });

  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files, notes };
}
