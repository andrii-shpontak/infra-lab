import type { ProxyNode } from '../model/types';
import type { TraceLocation } from '../reachability/types';
import { localHost, poolsOf, type ResolvedRoute, type RouteHostGroup } from './routes';
import type { FileLanguage, GeneratorNote, LineSpan } from './types';
import { LineWriter } from './writer';
import { entrySpans, yamlLines } from './yamlOutput';

export interface ConfigFile {
  name: string;
  language: FileLanguage;
  content: string;
  spans: LineSpan[];
}

const at = (id: string): TraceLocation => ({ type: 'service', id });

const siteHost = (host: string, local: boolean): string => (local ? localHost(host) : host);

const CADDY_POLICY = {
  'round-robin': 'round_robin',
  'least-connections': 'least_conn',
  'ip-hash': 'ip_hash',
} as const;

/** Records the same lines for every member of a pool, so each service highlights its pool. */
function spanAll(w: LineWriter, pool: ResolvedRoute[], body: () => void): void {
  const [lead, ...rest] = pool;
  if (lead === undefined) return;
  const wrapped = rest.reduce<() => void>(
    (inner, member) => () => w.span(at(member.target.id), inner),
    body,
  );
  w.span(at(lead.target.id), wrapped);
}

function healthPathOf(pool: ResolvedRoute[]): string | null {
  for (const { target } of pool) {
    if (target.kind === 'app' && target.healthcheck !== null) return target.healthcheck.path;
  }
  return null;
}

const replicasOf = (entry: ResolvedRoute): number =>
  entry.target.kind === 'app' ? entry.target.replicas : 1;

function caddyReverseProxy(w: LineWriter, proxy: ProxyNode, pool: ResolvedRoute[]): void {
  const { policy, healthChecks } = proxy.loadBalancing;
  const [only] = pool;
  const dynamic =
    pool.length === 1 &&
    only !== undefined &&
    !only.unreachable &&
    replicasOf(only) > 1 &&
    only.upstream === `${only.target.name}:${String(only.route.targetPort)}`
      ? only
      : null;
  const options: string[] = [];
  if (dynamic !== null) {
    w.line(
      `# ${dynamic.target.name} has ${String(replicasOf(dynamic))} replicas: a plain upstream name is resolved once, so Caddy would use one of them.`,
    );
    options.push(`dynamic a ${dynamic.target.name} ${String(dynamic.route.targetPort)}`);
  }
  if (pool.length > 1 || dynamic !== null) options.push(`lb_policy ${CADDY_POLICY[policy]}`);
  if (healthChecks === 'active') {
    const path = healthPathOf(pool);
    if (path === null)
      w.line('# active health checks need a healthcheck path on the service: see the audit');
    else options.push(`health_uri ${path}`, 'health_interval 10s');
  } else if (healthChecks === 'passive') {
    options.push('fail_duration 30s');
  }
  for (const member of pool) {
    if (member.unreachable) w.line('# unreachable: see the audit');
    if (pool.length > 1 && replicasOf(member) > 1) {
      w.line(
        `# ${member.target.name} has ${String(replicasOf(member))} replicas, but Caddy cannot combine dynamic upstreams with several upstreams: split the replicas into services.`,
      );
    }
  }
  const upstreams = dynamic === null ? pool.map((member) => member.upstream).join(' ') : '';
  if (options.length === 0) {
    w.line(`reverse_proxy ${upstreams}`);
    return;
  }
  w.line(`reverse_proxy${upstreams === '' ? '' : ` ${upstreams}`} {`);
  w.indent(() => {
    for (const option of options) w.line(option);
  });
  w.line('}');
}

export function caddyfile(proxy: ProxyNode, routes: RouteHostGroup[], local: boolean): ConfigFile {
  const w = new LineWriter();
  w.line(
    local
      ? `# ${proxy.name} for your laptop: *.localhost names resolve to 127.0.0.1 and Caddy issues a local certificate.`
      : proxy.tls === 'auto'
        ? `# ${proxy.name}: Caddy requests and renews HTTPS certificates for every named site by itself.`
        : `# ${proxy.name}: TLS mode "${proxy.tls}": see the site blocks for where the certificate comes from.`,
  );
  for (const group of routes) {
    const host = siteHost(group.host, local);
    const plain = !local && proxy.tls === 'off' && host !== '';
    w.line();
    if (host === '') {
      w.line(
        '# No host name: Caddy cannot get a certificate for it, so this block serves plain HTTP.',
      );
    } else if (plain) {
      w.line(
        '# TLS is off for this proxy: the http:// prefix keeps Caddy from requesting a certificate.',
      );
    }
    w.line(`${host === '' ? ':80' : plain ? `http://${host}` : host} {`);
    w.indent(() => {
      if (!local && host !== '' && proxy.tls === 'internal') {
        w.line("tls internal # Caddy's own CA: a certificate no browser trusts");
      } else if (!local && host !== '' && proxy.tls === 'origin-ca') {
        w.line(
          '# Put the Cloudflare Origin CA certificate and key next to this file (see the notes).',
        );
        w.line('tls /etc/caddy/origin.pem /etc/caddy/origin-key.pem');
      }
      for (const pool of poolsOf(group)) {
        const [lead] = pool;
        if (lead === undefined) continue;
        const prefix = lead.route.pathPrefix;
        const matcher = prefix === '/' ? '' : ` ${prefix.endsWith('/') ? prefix : `${prefix}/`}*`;
        spanAll(w, pool, () => {
          w.line(`handle${matcher} {`);
          w.indent(() => {
            caddyReverseProxy(w, proxy, pool);
          });
          w.line('}');
        });
      }
    });
    w.line('}');
  }
  return {
    name: local ? 'Caddyfile.local' : 'Caddyfile',
    language: 'caddyfile',
    content: w.toString(),
    spans: w.spans,
  };
}

function nginxUpstream(w: LineWriter, proxy: ProxyNode, name: string, pool: ResolvedRoute[]): void {
  const { policy, healthChecks } = proxy.loadBalancing;
  w.line(`upstream ${name} {`);
  w.indent(() => {
    w.line(
      '# nginx resolves these names once at startup, so the containers must exist before it starts.',
    );
    if (healthChecks === 'active') {
      w.line(
        '# Active health checks are nginx Plus only; open source nginx cannot probe the healthcheck path.',
      );
    }
    if (policy === 'least-connections') w.line('least_conn;');
    if (policy === 'ip-hash') w.line('ip_hash;');
    const passive = healthChecks === 'passive' ? ' max_fails=3 fail_timeout=30s' : '';
    for (const member of pool) {
      if (member.unreachable) w.line('# unreachable: see the audit');
      w.line(`server ${member.upstream}${passive};`);
    }
  });
  w.line('}');
}

/** Where each TLS mode expects nginx's certificate; nginx cannot fetch one itself. */
export function nginxCertificatePaths(
  tls: ProxyNode['tls'],
  host: string,
): { certificate: string; key: string } {
  if (tls === 'auto') {
    return {
      certificate: `/etc/letsencrypt/live/${host}/fullchain.pem`,
      key: `/etc/letsencrypt/live/${host}/privkey.pem`,
    };
  }
  return tls === 'internal'
    ? { certificate: '/etc/nginx/ssl/selfsigned.pem', key: '/etc/nginx/ssl/selfsigned-key.pem' }
    : { certificate: '/etc/nginx/ssl/origin.pem', key: '/etc/nginx/ssl/origin-key.pem' };
}

export function nginxConf(proxy: ProxyNode, routes: RouteHostGroup[], local: boolean): ConfigFile {
  const w = new LineWriter();
  let upstreamCount = 0;
  const secure = !local && proxy.tls !== 'off';
  w.line(
    `# ${proxy.name}: nginx does not request certificates; add them with certbot or put Cloudflare in front for HTTPS.`,
  );
  w.line('events {}');
  w.line();
  w.line('http {');
  w.indent(() => {
    w.line('# Docker DNS. With a variable in proxy_pass nginx resolves the name per request;');
    w.line('# otherwise it resolves once at startup and fails if the container is not up yet.');
    w.line('resolver 127.0.0.11 valid=10s;');
    const upstreamNames = new Map<ResolvedRoute, string>();
    for (const group of routes) {
      for (const pool of poolsOf(group)) {
        const [lead] = pool;
        if (lead === undefined || pool.length < 2) continue;
        const name = `pool_${String(upstreamNames.size + 1)}`;
        upstreamNames.set(lead, name);
        w.line();
        spanAll(w, pool, () => {
          nginxUpstream(w, proxy, name, pool);
        });
      }
    }
    for (const group of routes) {
      const host = siteHost(group.host, local);
      w.line();
      w.line('server {');
      w.indent(() => {
        w.line(host === '' ? 'listen 80 default_server;' : 'listen 80;');
        if (secure && host !== '') {
          const paths = nginxCertificatePaths(proxy.tls, host);
          w.line('listen 443 ssl;');
          w.line(`ssl_certificate ${paths.certificate};`);
          w.line(`ssl_certificate_key ${paths.key};`);
        }
        w.line(`server_name ${host === '' ? '_' : host};`);
        for (const pool of poolsOf(group)) {
          const [entry] = pool;
          if (entry === undefined) continue;
          const poolName = upstreamNames.get(entry);
          w.line();
          spanAll(w, pool, () => {
            w.line(`location ${entry.route.pathPrefix} {`);
            w.indent(() => {
              if (poolName !== undefined) {
                w.line(`proxy_pass http://${poolName};`);
              } else {
                upstreamCount += 1;
                const variable = `$upstream_${String(upstreamCount)}`;
                if (entry.unreachable) w.line('# unreachable: see the audit');
                w.line(`set ${variable} ${entry.upstream};`);
                w.line(`proxy_pass http://${variable};`);
              }
              w.line('proxy_set_header Host $host;');
              w.line('proxy_set_header X-Real-IP $remote_addr;');
              w.line('proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;');
              w.line('proxy_set_header X-Forwarded-Proto $scheme;');
            });
            w.line('}');
          });
        }
      });
      w.line('}');
    }
    const hasCatchAll = routes.some((group) => group.host === '');
    if (routes.length > 0 && (!hasCatchAll || secure)) {
      w.line();
      w.line('# A Host that matches no server_name goes to the default server of the port, which');
      w.line('# is the FIRST server block unless one is marked default_server. This block closes');
      w.line(
        '# the connection instead of serving the first site (or its certificate) to strangers.',
      );
      w.line('server {');
      w.indent(() => {
        if (!hasCatchAll) w.line('listen 80 default_server;');
        if (secure) {
          w.line('listen 443 ssl default_server;');
          w.line('ssl_reject_handshake on;');
        }
        w.line('server_name _;');
        w.line('return 444;');
      });
      w.line('}');
    }
  });
  w.line('}');
  return {
    name: local ? 'nginx.local.conf' : 'nginx.conf',
    language: 'nginx',
    content: w.toString(),
    spans: w.spans,
  };
}

export function traefikStatic(proxy: ProxyNode): ConfigFile {
  const lines = yamlLines({
    entryPoints: { web: { address: ':80' }, websecure: { address: ':443' } },
    providers: { file: { filename: '/etc/traefik/dynamic.yml' } },
    certificatesResolvers: {
      letsencrypt: {
        acme: {
          email: 'you@example.com',
          storage: '/letsencrypt/acme.json',
          httpChallenge: { entryPoint: 'web' },
        },
      },
    },
  });
  const header = [
    `# ${proxy.name}: static configuration, read once at startup.`,
    "# Replace the email: Let's Encrypt uses it for expiry notices.",
  ];
  return {
    name: 'traefik.yml',
    language: 'yaml',
    content: `${[...header, ...lines].join('\n')}\n`,
    spans: [],
  };
}

export function traefikDynamic(
  proxy: ProxyNode,
  routes: RouteHostGroup[],
  local: boolean,
): ConfigFile {
  const routers: Record<string, unknown> = {};
  const services: Record<string, unknown> = {};
  const routerTargets: TraceLocation[] = [];
  const serviceTargets: TraceLocation[] = [];
  let index = 0;
  for (const group of routes) {
    const host = siteHost(group.host, local);
    for (const pool of poolsOf(group)) {
      const [entry] = pool;
      if (entry === undefined) continue;
      index += 1;
      const name = `${entry.target.name}-${String(index)}`;
      const prefix = entry.route.pathPrefix;
      const rules = [
        ...(host === '' ? [] : [`Host(\`${host}\`)`]),
        ...(prefix === '/' && host !== '' ? [] : [`PathPrefix(\`${prefix}\`)`]),
      ];
      const secure = host !== '' && (local || proxy.tls !== 'off');
      routers[name] = {
        rule: rules.join(' && '),
        entryPoints: [secure ? 'websecure' : 'web'],
        service: name,
        ...(secure
          ? { tls: local || proxy.tls !== 'auto' ? {} : { certResolver: 'letsencrypt' } }
          : {}),
      };
      const { policy, healthChecks } = proxy.loadBalancing;
      const healthPath = healthPathOf(pool);
      services[name] = {
        loadBalancer: {
          servers: pool.map((member) => ({ url: `http://${member.upstream}` })),
          ...(healthChecks === 'active' && healthPath !== null
            ? { healthCheck: { path: healthPath, interval: '10s', timeout: '3s' } }
            : {}),
          ...(policy === 'ip-hash' && pool.length > 1 ? { sticky: { cookie: {} } } : {}),
        },
      };
      routerTargets.push(at(entry.target.id));
      serviceTargets.push(at(entry.target.id));
    }
  }
  const certificates =
    !local && proxy.tls === 'origin-ca'
      ? {
          tls: {
            certificates: [{ certFile: '/certs/origin.pem', keyFile: '/certs/origin-key.pem' }],
          },
        }
      : {};
  const lines = yamlLines({ http: { routers, services }, ...certificates });
  const header = [
    local
      ? `# ${proxy.name} for your laptop: *.localhost names and Traefik's built-in self-signed certificate (curl -k).`
      : `# ${proxy.name}: dynamic configuration, Traefik reloads it when the file changes.`,
  ];
  const body = [...header, ...lines];
  const routersLine = body.indexOf('  routers:');
  const servicesLine = body.indexOf('  services:');
  const spans = [
    ...(routersLine === -1 ? [] : entrySpans(body, routersLine, routerTargets, 0)),
    ...(servicesLine === -1 ? [] : entrySpans(body, servicesLine, serviceTargets, 0)),
  ].sort((a, b) => a.from - b.from);
  return {
    name: local ? 'dynamic.local.yml' : 'dynamic.yml',
    language: 'yaml',
    content: `${body.join('\n')}\n`,
    spans,
  };
}

/** What the chosen balancing settings cannot express in this proxy's own config language. */
export function balancingNotes(proxy: ProxyNode, routes: RouteHostGroup[]): GeneratorNote[] {
  const { policy, healthChecks } = proxy.loadBalancing;
  const pooled = routes.some((group) => poolsOf(group).some((pool) => pool.length > 1));
  const notes: string[] = [];
  if (proxy.engine === 'nginx' && healthChecks === 'active' && routes.length > 0) {
    notes.push(
      `${proxy.name} uses active health checks, which are nginx Plus only: the open source config has no probes, so a dead upstream still gets requests.`,
    );
  }
  if (proxy.engine === 'traefik' && healthChecks === 'passive' && routes.length > 0) {
    notes.push(
      `${proxy.name} uses passive health checks, but Traefik's file provider only supports active ones: no health check was written.`,
    );
  }
  if (proxy.engine === 'traefik' && policy === 'least-connections' && pooled) {
    notes.push(
      `Traefik has no least-connections policy: ${proxy.name} balances its pools with weighted round robin.`,
    );
  }
  return notes.map((message) => ({ message, at: at(proxy.id) }));
}

/** Ingress rules for a locally managed tunnel; a token-run connector takes its rules from the dashboard instead. */
export function cloudflaredConfig(proxy: ProxyNode, routes: RouteHostGroup[]): ConfigFile {
  const w = new LineWriter('  ');
  w.line(`# ${proxy.name}: configuration for a locally managed tunnel.`);
  w.line('# The compose file runs the connector with a token (a remotely managed tunnel): its');
  w.line('# ingress rules live in Zero Trust > Networks > Tunnels > Public hostname. This file is');
  w.line('# the same rules as text, for `cloudflared tunnel --config config.yml run`.');
  w.line(`tunnel: ${proxy.id}`);
  w.line(`credentials-file: /etc/cloudflared/${proxy.id}.json`);
  w.line('ingress:');
  w.indent(() => {
    // The first matching rule wins, so rules for a host come before host-less ones, and the final rule matches everything.
    const ordered = [...routes].sort((x, y) => Number(x.host === '') - Number(y.host === ''));
    let catchAll: ResolvedRoute | null = null;
    for (const group of ordered) {
      for (const pool of poolsOf(group)) {
        const [lead] = pool;
        if (lead === undefined) continue;
        if (group.host === '' && lead.route.pathPrefix === '/') {
          catchAll = lead;
          continue;
        }
        spanAll(w, pool, () => {
          if (pool.length > 1) {
            w.line(
              '# cloudflared sends each request to one service only: balance the pool before the tunnel (Cloudflare Load Balancing).',
            );
          }
          if (lead.unreachable) w.line('# unreachable: see the audit');
          const first = group.host === '' ? 'path' : 'hostname';
          w.line(`- ${first}: ${group.host === '' ? `^${lead.route.pathPrefix}` : group.host}`);
          w.indent(() => {
            if (group.host !== '' && lead.route.pathPrefix !== '/') {
              w.line(`path: ^${lead.route.pathPrefix}`);
            }
            w.line(`service: http://${lead.upstream}`);
          });
        });
      }
    }
    if (catchAll === null) {
      w.line('- service: http_status:404');
    } else {
      const last = catchAll;
      w.span(at(last.target.id), () => {
        w.line(`- service: http://${last.upstream}`);
      });
    }
  });
  return {
    name: 'config.yml',
    language: 'yaml',
    content: w.toString(),
    spans: w.spans,
  };
}
