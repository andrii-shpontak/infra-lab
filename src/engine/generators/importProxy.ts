import { createNode } from '../graph/factories';
import { DEFAULT_LOAD_BALANCING } from '../model/defaults';
import { uniqueName } from '../model/names';
import type {
  AppNode,
  InfraGraph,
  LoadBalancingPolicy,
  OriginTls,
  PortPublish,
  ProxyHealthChecks,
  ProxyNode,
} from '../model/types';
import type { Random } from '../random';
import { ConfigSyntaxError, parseConfig, type Directive } from './configSyntax';
import { dockerNetworkIds, toNodeName } from './importCompose';
import type { ProxyImportOptions, ProxyImportResult } from './types';

interface UpstreamRef {
  host: string;
  port: number;
  /** The address as written, for notes. */
  raw: string;
}

interface RouteDraft {
  host: string;
  pathPrefix: string;
  upstreams: UpstreamRef[];
}

interface Draft {
  routes: RouteDraft[];
  tlsModes: OriginTls[];
  policy: LoadBalancingPolicy | null;
  healthChecks: ProxyHealthChecks | null;
  notes: string[];
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);
const TLS_PRIORITY: OriginTls[] = ['origin-ca', 'internal', 'auto', 'off'];
const CHECK_STRENGTH: ProxyHealthChecks[] = ['none', 'passive', 'active'];

function note(draft: Draft, message: string): void {
  if (!draft.notes.includes(message)) draft.notes.push(message);
}

function setPolicy(draft: Draft, policy: LoadBalancingPolicy): void {
  if (draft.policy !== null && draft.policy !== policy) {
    note(
      draft,
      `The config balances with more than one policy, but the lab sets one per proxy: it keeps ${draft.policy}.`,
    );
    return;
  }
  draft.policy = policy;
}

function raiseChecks(draft: Draft, checks: ProxyHealthChecks): void {
  if (CHECK_STRENGTH.indexOf(checks) > CHECK_STRENGTH.indexOf(draft.healthChecks ?? 'none')) {
    draft.healthChecks = checks;
  }
}

/** Accepts `host`, `host:port`, `scheme://host:port/uri` and `[::1]:port`; anything else is not an address. */
function parseUpstream(value: string): (UpstreamRef & { uri: string }) | null {
  const match = /^(?:(https?):\/\/)?(?:\[([^\]]+)\]|([^/:\s$]*))(?::(\d+))?(\/.*)?$/.exec(value);
  if (!match) return null;
  const host = (match[2] ?? match[3] ?? '').toLowerCase();
  const port = match[4] === undefined ? (match[1] === 'https' ? 443 : 80) : Number(match[4]);
  if (host === '' && match[4] === undefined) return null;
  return { host: host === '' ? 'localhost' : host, port, raw: value, uri: match[5] ?? '' };
}

function normalizePrefix(raw: string): string | null {
  if (!raw.startsWith('/') && raw !== '*') return null;
  const trimmed = raw.replace(/\*+$/, '').replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

function addRoutes(draft: Draft, hosts: string[], pathPrefix: string, upstreams: UpstreamRef[]) {
  if (upstreams.length === 0) return;
  for (const host of hosts) draft.routes.push({ host, pathPrefix, upstreams });
}

interface SiteContext {
  hosts: string[];
  label: string;
  tls: OriginTls | null;
}

interface CaddyAddress {
  host: string;
  plain: boolean;
}

function caddyAddress(draft: Draft, raw: string): CaddyAddress | null {
  const match = /^(?:(https?):\/\/)?([^/:]*)(?::(\d+))?(\/.*)?$/.exec(raw);
  if (!match) {
    note(draft, `Skipped the site address "${raw}": it is not a host name or a port.`);
    return null;
  }
  const port = match[3] === undefined ? null : Number(match[3]);
  if (port !== null && port !== 80 && port !== 443) {
    note(
      draft,
      `Site ${raw} listens on port ${String(port)}: the lab's proxy always listens on 80 and 443, so the port was dropped.`,
    );
  }
  if (match[4] !== undefined) {
    note(
      draft,
      `Site ${raw}: the path after the host name was ignored; use handle blocks instead.`,
    );
  }
  return { host: (match[2] ?? '').toLowerCase(), plain: match[1] === 'http' || port === 80 };
}

function caddyTls(draft: Draft, site: SiteContext, words: string[]): void {
  const [, first, second] = words;
  if (first === 'internal') {
    site.tls = 'internal';
  } else if (first !== undefined && second !== undefined) {
    site.tls = 'origin-ca';
    note(
      draft,
      `Site ${site.label} uses your own certificate (tls ${first} ${second}). The lab calls that mode origin-ca: a certificate you provide yourself, which browsers only trust if a public CA signed it.`,
    );
  } else {
    note(
      draft,
      `Skipped "tls ${words.slice(1).join(' ')}" on ${site.label}: the lab models tls internal and your own certificate only.`,
    );
  }
}

function caddyReverseProxy(
  draft: Draft,
  site: SiteContext,
  directive: Directive,
  prefix: string,
): void {
  let pathPrefix = prefix;
  const upstreamWords = directive.words.slice(1);
  const matcher = upstreamWords[0];
  if (matcher !== undefined && /^[/@*]/.test(matcher)) {
    upstreamWords.shift();
    const normalized = normalizePrefix(matcher);
    if (normalized === null) {
      note(draft, `Skipped a reverse_proxy on ${site.label}: named matchers are not supported.`);
      return;
    }
    if (prefix === '/') pathPrefix = normalized;
  }
  const addresses = [...upstreamWords];
  for (const option of directive.children ?? []) {
    const [name = '', first, second, third] = option.words;
    switch (name) {
      case 'to':
        addresses.push(...option.words.slice(1));
        break;
      case 'dynamic':
        if (first === 'a' && second !== undefined && third !== undefined) {
          addresses.push(`${second}:${third}`);
        } else {
          note(
            draft,
            `Skipped "dynamic ${option.words.slice(1).join(' ')}": only "dynamic a" is supported.`,
          );
        }
        break;
      case 'lb_policy':
        if (first === 'round_robin') setPolicy(draft, 'round-robin');
        else if (first === 'least_conn') setPolicy(draft, 'least-connections');
        else if (first === 'ip_hash' || first === 'client_ip_hash') setPolicy(draft, 'ip-hash');
        else
          note(
            draft,
            `Skipped lb_policy ${first ?? ''}: the lab models round robin, least connections and IP hash.`,
          );
        break;
      case 'health_uri':
        raiseChecks(draft, 'active');
        break;
      case 'health_interval':
        break;
      case 'fail_duration':
      case 'max_fails':
        raiseChecks(draft, 'passive');
        break;
      default:
        note(draft, `Skipped "${name}" inside reverse_proxy: the lab does not model it.`);
    }
  }
  const upstreams: UpstreamRef[] = [];
  for (const address of addresses) {
    const parsed = parseUpstream(address);
    if (parsed === null) {
      note(
        draft,
        `Skipped the upstream "${address}" on ${site.label}: it is not a host:port address.`,
      );
    } else {
      upstreams.push(parsed);
    }
  }
  if (upstreams.length === 0) {
    note(draft, `Skipped a reverse_proxy on ${site.label}: it has no usable upstream.`);
    return;
  }
  addRoutes(draft, site.hosts, pathPrefix, upstreams);
}

function walkCaddySite(draft: Draft, site: SiteContext, body: Directive[], prefix: string): void {
  for (const directive of body) {
    const [name = '', first] = directive.words;
    switch (name) {
      case 'reverse_proxy':
        caddyReverseProxy(draft, site, directive, prefix);
        break;
      case 'handle':
      case 'handle_path':
      case 'route': {
        const normalized = first === undefined ? prefix : normalizePrefix(first);
        if (normalized === null) {
          note(
            draft,
            `Skipped a ${name} block on ${site.label}: only path matchers are supported.`,
          );
          break;
        }
        if (name === 'handle_path') {
          note(
            draft,
            `handle_path ${first ?? ''} on ${site.label} removes the path prefix before proxying; the lab keeps the prefix, so check what the upstream expects.`,
          );
        }
        walkCaddySite(
          draft,
          site,
          directive.children ?? [],
          first === undefined ? prefix : normalized,
        );
        break;
      }
      case 'tls':
        caddyTls(draft, site, directive.words);
        break;
      case 'import':
        note(
          draft,
          `Skipped "${directive.words.join(' ')}" on ${site.label}: imports are not followed, paste the snippet's content in instead.`,
        );
        break;
      default:
        note(draft, `Skipped "${name}" on ${site.label}: the lab models proxying only.`);
    }
  }
}

function parseCaddyfile(text: string, draft: Draft): void {
  for (const directive of parseConfig(text, 'caddy')) {
    const [first = ''] = directive.words;
    if (directive.words.length === 0 && directive.children) {
      note(draft, 'Skipped the global options block: the lab does not model Caddy global options.');
      continue;
    }
    if (first.startsWith('(')) {
      note(
        draft,
        `Skipped the snippet ${first}: snippets and the import lines that use them are not followed.`,
      );
      continue;
    }
    if (!directive.children) {
      note(draft, `Skipped "${directive.words.join(' ')}" outside a site block.`);
      continue;
    }
    const addresses = directive.words
      .flatMap((word) => word.split(','))
      .map((word) => word.trim())
      .filter((word) => word !== '')
      .flatMap((word) => caddyAddress(draft, word) ?? []);
    const site: SiteContext = {
      hosts: addresses.map((address) => address.host),
      label: directive.words.join(' ').replace(/,\s*$/, ''),
      tls: null,
    };
    walkCaddySite(draft, site, directive.children, '/');
    const named = addresses.filter((address) => address.host !== '');
    if (named.length > 0) {
      const plain = named.every((address) => address.plain);
      draft.tlsModes.push(plain ? 'off' : (site.tls ?? 'auto'));
    }
  }
}

interface NginxUpstream {
  members: UpstreamRef[];
  policy: LoadBalancingPolicy | null;
  passive: boolean;
}

function nginxUpstreams(draft: Draft, top: Directive[]): Map<string, NginxUpstream> {
  const pools = new Map<string, NginxUpstream>();
  for (const directive of top) {
    const [name, label] = directive.words;
    if (name !== 'upstream' || label === undefined || !directive.children) continue;
    const pool: NginxUpstream = { members: [], policy: null, passive: false };
    for (const entry of directive.children) {
      const [keyword = '', value] = entry.words;
      if (keyword === 'server' && value !== undefined) {
        const parsed = parseUpstream(value);
        if (parsed === null) {
          note(
            draft,
            `Skipped the upstream server "${value}" in ${label}: it is not a host:port address.`,
          );
        } else {
          pool.members.push(parsed);
        }
        if (entry.words.some((word) => word.startsWith('max_fails='))) pool.passive = true;
        if (entry.words.some((word) => word.startsWith('weight='))) {
          note(draft, `Skipped weight in upstream ${label}: the lab spreads requests evenly.`);
        }
      } else if (keyword === 'least_conn') {
        pool.policy = 'least-connections';
      } else if (keyword === 'ip_hash') {
        pool.policy = 'ip-hash';
      } else {
        note(draft, `Skipped "${keyword}" in upstream ${label}: the lab does not model it.`);
      }
    }
    pools.set(label, pool);
  }
  return pools;
}

function nginxTlsMode(draft: Draft, certificate: string | null, label: string): OriginTls {
  if (certificate === null) {
    note(draft, `Server ${label} listens with ssl but has no ssl_certificate: treated as auto.`);
    return 'auto';
  }
  if (certificate.includes('/etc/letsencrypt/')) return 'auto';
  if (certificate.includes('selfsigned')) return 'internal';
  note(
    draft,
    `Server ${label} uses the certificate ${certificate}. The lab calls a certificate you provide yourself origin-ca: browsers trust it only if a public CA signed it.`,
  );
  return 'origin-ca';
}

function nginxLocation(
  draft: Draft,
  location: Directive,
  hosts: string[],
  label: string,
  pools: Map<string, NginxUpstream>,
  serverVars: Map<string, string>,
): void {
  const words = location.words.slice(1);
  const path = words[words.length - 1];
  const modifier = words.length > 1 ? words[0] : undefined;
  if (path === undefined || modifier === '~' || modifier === '~*' || path.startsWith('@')) {
    note(
      draft,
      `Skipped the location "${words.join(' ')}" in ${label}: only prefix locations are supported.`,
    );
    return;
  }
  if (modifier === '=') {
    note(draft, `The exact location "= ${path}" in ${label} was imported as a prefix.`);
  }
  const prefix = normalizePrefix(path);
  if (prefix === null) {
    note(draft, `Skipped the location "${path}" in ${label}: it is not a path.`);
    return;
  }
  const vars = new Map(serverVars);
  let target: string | null = null;
  for (const entry of location.children ?? []) {
    const [name = '', first, second] = entry.words;
    if (name === 'set' && first !== undefined && second !== undefined) vars.set(first, second);
    else if (name === 'proxy_pass') target = first ?? null;
    else note(draft, `Skipped "${name}" in ${label}: the lab does not model it.`);
  }
  if (target === null) {
    note(
      draft,
      `Skipped the location ${path} in ${label}: it has no proxy_pass (it serves files or redirects).`,
    );
    return;
  }
  const scheme = /^https:/.test(target) ? 'https://' : 'http://';
  const bare = target.replace(/^https?:\/\//, '');
  const variable = /^(\$\w+)$/.exec(bare.split('/')[0] ?? '')?.[1];
  const resolved = variable === undefined ? bare : (vars.get(variable) ?? null);
  const pool = resolved === null ? undefined : pools.get(resolved.split('/')[0] ?? '');
  if (resolved === null) {
    note(
      draft,
      `Skipped the location ${path} in ${label}: proxy_pass uses ${variable ?? ''}, which has no set line.`,
    );
    return;
  }
  let upstreams: UpstreamRef[];
  if (pool) {
    upstreams = pool.members;
    if (pool.policy) setPolicy(draft, pool.policy);
    if (pool.passive) raiseChecks(draft, 'passive');
  } else {
    const parsed = parseUpstream(resolved.includes('://') ? resolved : `${scheme}${resolved}`);
    if (parsed === null) {
      note(
        draft,
        `Skipped the location ${path} in ${label}: "${target}" is not a host:port address.`,
      );
      return;
    }
    if (variable === undefined && parsed.uri !== '') {
      note(
        draft,
        `proxy_pass ${target} in ${label} has a URI part: nginx replaces the matched prefix with it, the lab does not.`,
      );
    }
    upstreams = [parsed];
  }
  addRoutes(draft, hosts, prefix, upstreams);
}

function nginxServer(draft: Draft, server: Directive, pools: Map<string, NginxUpstream>): void {
  const body = server.children ?? [];
  const names = body
    .filter((entry) => entry.words[0] === 'server_name')
    .flatMap((entry) => entry.words.slice(1));
  const hosts = names.flatMap((name) => {
    if (name === '_' || name === '') return [''];
    if (name.startsWith('~')) {
      note(draft, `Skipped the regex server_name ${name}: it is not supported.`);
      return [];
    }
    return [name.toLowerCase()];
  });
  if (names.length === 0) hosts.push('');
  const label = names.length === 0 ? `on line ${String(server.line)}` : names.join(' ');
  const secure = body.some(
    (entry) =>
      entry.words[0] === 'listen' &&
      (entry.words.includes('ssl') || /(?:^|:)443$/.test(entry.words[1] ?? '')),
  );
  const certificate = body.find((entry) => entry.words[0] === 'ssl_certificate')?.words[1] ?? null;
  const vars = new Map<string, string>();
  const routesBefore = draft.routes.length;
  for (const entry of body) {
    const [name = '', first, second] = entry.words;
    switch (name) {
      case 'listen':
      case 'server_name':
      case 'ssl_certificate':
      case 'ssl_certificate_key':
      case 'ssl_reject_handshake':
        break;
      case 'set':
        if (first !== undefined && second !== undefined) vars.set(first, second);
        break;
      case 'location':
        nginxLocation(draft, entry, hosts, label, pools, vars);
        break;
      case 'return':
        // The generated catch-all server closes the connection for unknown hosts; that is the lab's own default.
        if (first !== '444')
          note(
            draft,
            `Skipped "return ${entry.words.slice(1).join(' ')}" in ${label}: the lab does not model it.`,
          );
        break;
      default:
        note(draft, `Skipped "${name}" in ${label}: the lab does not model it.`);
    }
  }
  if (draft.routes.length > routesBefore && hosts.some((host) => host !== '')) {
    draft.tlsModes.push(secure ? nginxTlsMode(draft, certificate, label) : 'off');
  }
}

function parseNginx(text: string, draft: Draft): void {
  const top = parseConfig(text, 'nginx');
  const http = top.filter((entry) => entry.words[0] === 'http' && entry.children);
  const scope = [...top, ...http.flatMap((entry) => entry.children ?? [])];
  const pools = nginxUpstreams(draft, scope);
  for (const directive of scope) {
    const [name = ''] = directive.words;
    if (name === 'server') {
      nginxServer(draft, directive, pools);
    } else if (name === 'events') {
      if ((directive.children ?? []).length > 0) {
        note(draft, 'Skipped the events block: the lab does not model worker settings.');
      }
    } else if (name === 'include') {
      note(
        draft,
        `Skipped "${directive.words.join(' ')}": include files are not followed, paste their content in instead.`,
      );
    } else if (name !== 'http' && name !== 'upstream') {
      note(draft, `Skipped "${name}": the lab does not model it.`);
    }
  }
}

function chooseTls(draft: Draft, fallback: OriginTls): OriginTls {
  const present = TLS_PRIORITY.filter((mode) => draft.tlsModes.includes(mode));
  const [chosen] = present;
  if (chosen === undefined) return fallback;
  if (present.length > 1) {
    note(
      draft,
      `The sites use different TLS modes (${present.join(', ')}), but the lab sets one per proxy: it uses ${chosen}.`,
    );
  }
  return chosen;
}

function stubName(upstream: UpstreamRef): string {
  if (LOOPBACK.has(upstream.host)) return `localhost-${String(upstream.port)}`;
  return /^[\d.]+$/.test(upstream.host) ? `upstream-${upstream.host}` : upstream.host;
}

function describeContext(options: ProxyImportOptions): string {
  return options.engine === 'caddy' ? 'Caddyfile' : 'nginx.conf';
}

export function importProxyConfig(
  graph: InfraGraph,
  text: string,
  options: ProxyImportOptions,
  random: Random,
): ProxyImportResult | { error: string } {
  const draft: Draft = { routes: [], tlsModes: [], policy: null, healthChecks: null, notes: [] };
  try {
    if (options.engine === 'caddy') parseCaddyfile(text, draft);
    else parseNginx(text, draft);
  } catch (error) {
    if (error instanceof ConfigSyntaxError) {
      return {
        error: `This ${describeContext(options)} has a syntax error on line ${String(error.line)}: ${error.message}`,
      };
    }
    throw error;
  }
  if (draft.routes.length === 0) {
    return {
      error:
        options.engine === 'caddy'
          ? 'No routes found: add a site block with a reverse_proxy, like example.com { reverse_proxy api:3000 }.'
          : 'No routes found: add a server block with a location that has a proxy_pass.',
    };
  }

  const { environmentId } = options;
  const host = graph.hosts.find((candidate) => candidate.id === options.hostId) ?? null;
  const taken = graph.nodes.filter((n) => n.environmentId === environmentId).map((n) => n.name);
  const inEnvironment = graph.nodes.filter((n) => n.environmentId === environmentId);
  const created = new Map<string, AppNode>();
  const targetOf = (upstream: UpstreamRef): { id: string } => {
    const wanted = stubName(upstream);
    const existing = inEnvironment.find(
      (node) => node.name === wanted || node.name === toNodeName(wanted),
    );
    if (existing && !LOOPBACK.has(upstream.host)) return existing;
    const known = created.get(wanted);
    if (known) {
      if (!known.listen.some((spec) => spec.port === upstream.port)) {
        known.listen.push({ address: '0.0.0.0', port: upstream.port, protocol: 'http' });
      }
      return known;
    }
    const app = createNode({ kind: 'app' }, graph, random, environmentId);
    if (app.kind !== 'app') throw new Error('createNode returned the wrong kind');
    app.name = uniqueName(toNodeName(wanted), taken);
    taken.push(app.name);
    app.source = { type: 'image', image: 'nginx:alpine' };
    app.variables = [];
    app.listen = [{ address: '0.0.0.0', port: upstream.port, protocol: 'http' }];
    created.set(wanted, app);
    note(
      draft,
      LOOPBACK.has(upstream.host)
        ? `The upstream ${upstream.raw} points at localhost. Inside a container, localhost is the proxy container itself, not your app, so the route would never reach it. On a real server it meant a process running directly on the host. In Docker the proxy has to use the service name instead, for example api:${String(upstream.port)}. ${app.name} is a stand-in: replace the image or point the route at your real service.`
        : `${upstream.host} matches no service in this environment, so ${app.name} was created as a stand-in on port ${String(upstream.port)}: replace the image with the real one.`,
    );
    return app;
  };

  const routes = draft.routes.flatMap((route) =>
    route.upstreams.map((upstream) => ({
      id: random.id(),
      host: route.host,
      pathPrefix: route.pathPrefix,
      targetId: targetOf(upstream).id,
      targetPort: upstream.port,
    })),
  );
  const unique = routes.filter(
    (route, index) =>
      routes.findIndex(
        (other) =>
          other.host === route.host &&
          other.pathPrefix === route.pathPrefix &&
          other.targetId === route.targetId &&
          other.targetPort === route.targetPort,
      ) === index,
  );

  const proxy = createNode({ kind: 'proxy', engine: options.engine }, graph, random, environmentId);
  if (proxy.kind !== 'proxy') throw new Error('createNode returned the wrong kind');
  proxy.name = uniqueName(proxy.name, taken);
  proxy.routes = unique;
  proxy.loadBalancing = {
    policy: draft.policy ?? DEFAULT_LOAD_BALANCING.policy,
    healthChecks: draft.healthChecks ?? DEFAULT_LOAD_BALANCING.healthChecks,
  };
  proxy.tls = chooseTls(draft, proxy.tls);

  if (host !== null) {
    const publish: PortPublish[] = [80, 443].map((port) => ({
      hostAddress: '0.0.0.0',
      hostPort: port,
      containerPort: port,
      protocol: 'tcp',
    }));
    const place = (node: AppNode | ProxyNode, ports: PortPublish[]): void => {
      node.placement = {
        hostId: host.id,
        dockerNetworkIds: dockerNetworkIds(host, [], random),
        publish: ports,
        kubernetes: null,
      };
    };
    place(proxy, publish);
    for (const app of created.values()) place(app, []);
  }
  graph.nodes.push(proxy, ...created.values());
  return {
    graph,
    nodeIds: [proxy.id, ...[...created.values()].map((app) => app.id)],
    notes: draft.notes,
  };
}
