import { containerAddresses } from '../graph/derived';
import { deriveEdges } from '../graph/edges';
import type { InfraGraph, InfraNode, ProxyNode, ProxyRoute } from '../model/types';
import { acmeProblem } from '../reachability/acme';
import { connectionRequest, variableTargets } from '../reachability/suggest';
import { parseTarget } from '../reachability/target';
import { trace } from '../reachability/trace';
import type { TraceRequest } from '../reachability/types';
import { containerState } from '../resources/state';
import type { TimelineEvent } from '../simulation/types';
import { hash, hex } from './format';

export interface LogOptions {
  /** Events of the running simulation; the ones that belong to this service end the log. */
  simEvents: readonly TimelineEvent[] | null;
}

/** Fixed so the same project always prints the same log. */
const EPOCH = Date.UTC(2026, 0, 1, 8, 0, 0);

type FailureKind = 'dns' | 'timeout' | 'refused' | 'reset';

interface Failure {
  kind: FailureKind;
  /** The name the client looked up (`dns`) or the address it dialled. */
  host: string;
  ip: string;
  port: number;
  /** What the client printed, verbatim. */
  symptom: string;
}

type Level = 'info' | 'error' | 'notice';

const pad = (value: number, width = 2): string => String(value).padStart(width, '0');

function parts(ms: number) {
  const date = new Date(ms);
  return {
    date: `${String(date.getUTCFullYear())}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`,
    slashDate: `${String(date.getUTCFullYear())}/${pad(date.getUTCMonth() + 1)}/${pad(date.getUTCDate())}`,
    time: `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`,
    millis: pad(date.getUTCMilliseconds(), 3),
  };
}

/** What `node` prints when a connection to `request.target` fails; `null` when the connection works. */
function failureOf(graph: InfraGraph, request: TraceRequest): Failure | null {
  const result = trace(graph, request);
  if (result.outcome.kind !== 'blocked') return null;
  const { symptom } = result.outcome;
  const dialled = parseTarget(request.target);
  const host = typeof dialled === 'string' ? request.target : dialled.host;
  const port = typeof dialled === 'string' ? 0 : dialled.port;
  const address = /(\d+\.\d+\.\d+\.\d+):(\d+)/.exec(symptom);
  const ip = address?.[1] ?? host;
  const actualPort = address?.[2] === undefined ? port : Number(address[2]);
  const named = /ENOTFOUND (\S+)/.exec(symptom);
  if (named !== null) return { kind: 'dns', host: named[1] ?? host, ip, port, symptom };
  const kind = symptom.includes('ETIMEDOUT')
    ? 'timeout'
    : symptom.includes('ECONNREFUSED')
      ? 'refused'
      : 'reset';
  return { kind, host, ip, port: actualPort, symptom };
}

interface Dependency {
  request: TraceRequest;
  /** The proxy route that sends traffic there; `null` for an app's own connection. */
  route: ProxyRoute | null;
}

/** The requests a service makes on its own: proxies dial their routes, apps dial the URLs in their variables. */
function dependenciesOf(graph: InfraGraph, node: InfraNode): Dependency[] {
  const result: Dependency[] = [];
  for (const edge of deriveEdges(graph)) {
    if (edge.sourceId !== node.id) continue;
    const request = connectionRequest(graph, edge);
    if (request === null) continue;
    const route =
      node.kind === 'proxy' && edge.kind === 'route'
        ? (node.routes.find((candidate) => candidate.targetId === edge.targetId) ?? null)
        : null;
    result.push({ request, route });
  }
  if (node.kind === 'app') {
    for (const { target } of variableTargets(graph, node)) {
      if (!result.some((dependency) => dependency.request.target === target)) {
        result.push({
          request: { source: { kind: 'service', nodeId: node.id }, target },
          route: null,
        });
      }
    }
  }
  return result;
}

const upstreamUrl = (failure: Failure): string => `http://${failure.ip}:${String(failure.port)}/`;

/** Go's net errors, which both Caddy and Traefik pass through. */
function goError(failure: Failure, fromIp: string, fromPort: number): string {
  const to = `${failure.ip}:${String(failure.port)}`;
  switch (failure.kind) {
    case 'dns':
      return `dial tcp: lookup ${failure.host} on 127.0.0.11:53: no such host`;
    case 'timeout':
      return `dial tcp ${to}: i/o timeout`;
    case 'refused':
      return `dial tcp ${to}: connect: connection refused`;
    case 'reset':
      return `readfrom tcp ${fromIp}:${String(fromPort)}->${to}: read: connection reset by peer`;
  }
}

const NGINX_ERRORS: Record<Exclude<FailureKind, 'dns'>, string> = {
  refused: 'connect() failed (111: Connection refused) while connecting to upstream',
  timeout: 'upstream timed out (110: Connection timed out) while connecting to upstream',
  reset:
    'recv() failed (104: Connection reset by peer) while reading response header from upstream',
};

function acmeSuccessAndFailure(
  proxy: ProxyNode,
  graph: InfraGraph,
): { host: string; error: string | null }[] {
  if (proxy.tls !== 'auto') return [];
  const hosts = [...new Set(proxy.routes.map((route) => route.host).filter((host) => host !== ''))];
  return hosts.map((host) => ({ host, error: acmeProblem(graph, proxy, host)?.error ?? null }));
}

/** `urn:ietf:params:acme:error:dns :: detail` is the model's wording; the ACME client prints it as `HTTP 400 type - detail`. */
function splitAcmeError(error: string): { type: string; detail: string; status: number } {
  const [type = error, ...rest] = error.split(' :: ');
  return {
    type: type.replace('urn:ietf:params:acme:error:', ''),
    detail: rest.join(' :: '),
    status: type.endsWith(':unauthorized') ? 403 : 400,
  };
}

function formatLine(
  engine: string,
  level: Level,
  message: string,
  at: number,
  extra: Record<string, unknown> = {},
  logger?: string,
): string {
  const p = parts(at);
  const word = level === 'error' ? 'error' : level;
  switch (engine) {
    case 'caddy':
      return JSON.stringify({
        level: level === 'notice' ? 'info' : level,
        ts: Number((at / 1000).toFixed(6)),
        ...(logger === undefined ? {} : { logger }),
        msg: message,
        ...extra,
      });
    case 'nginx':
    case 'ingress':
      return `${p.slashDate} ${p.time} [${word === 'info' ? 'notice' : word}] 1#1: ${message}`;
    case 'traefik': {
      const fields = Object.entries(extra)
        .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
        .join(' ');
      return `time="${p.date}T${p.time}Z" level=${level === 'notice' ? 'info' : level} msg=${JSON.stringify(message)}${fields === '' ? '' : ` ${fields}`}`;
    }
    case 'postgres':
      return `${p.date} ${p.time}.${p.millis} UTC [1] ${/^(PANIC|FATAL):/.test(message) ? message : `${level === 'error' ? 'ERROR' : 'LOG'}:  ${message}`}`;
    case 'mysql':
      return `${p.date}T${p.time}.${p.millis}000Z 0 [${level === 'error' ? 'ERROR' : 'System'}] [MY-010931] [Server] ${message}`;
    case 'redis':
      return `1:M ${pad(new Date(at).getUTCDate())} Jan 2026 ${p.time}.${p.millis} ${level === 'error' ? '#' : '*'} ${message}`;
    case 'mongo':
      return JSON.stringify({
        t: { $date: `${p.date}T${p.time}.${p.millis}+00:00` },
        s: level === 'error' ? 'E' : 'I',
        c: 'CONTROL',
        id: 23378,
        ctx: 'main',
        msg: message,
      });
    default:
      return message;
  }
}

/**
 * What `docker logs` / `kubectl logs` shows for one service. Everything comes from the model:
 * start-up lines of the engine, the certificate outcome, one error per dependency the trace blocks,
 * and the simulation's events for this service.
 */
export function containerLogs(graph: InfraGraph, node: InfraNode, options: LogOptions): string[] {
  const state = containerState(graph, node);
  if (state.status !== 'restarting') return serviceLogs(graph, node, options, null);
  // A crash-looping container prints its start-up again after every kill, so the log is a few cycles of it.
  const engine = node.kind === 'database' ? node.engine : 'app';
  return [0, 1, 2].flatMap((cycle) => [
    ...serviceLogs(graph, node, options, cycle),
    ...state.logLines.map((message, index) =>
      formatLine(
        engine,
        'error',
        message,
        EPOCH + (hash(node.id) % 3600) * 1000 + cycle * 30_000 + 20_000 + index * 4,
      ),
    ),
  ]);
}

/** With `cycle` set, only the start-up lines of that restart. */
function serviceLogs(
  graph: InfraGraph,
  node: InfraNode,
  options: LogOptions,
  cycle: number | null,
): string[] {
  let ms = EPOCH + (hash(node.id) % 3600) * 1000 + (cycle ?? 0) * 30_000;
  let sequence = 0;
  const advance = (gap = 0): number => {
    sequence += 1;
    ms += gap + 3 + (hash(`${node.id}:${String(sequence)}`) % 400);
    return ms;
  };
  const lines: string[] = [];
  const own = containerAddresses(graph).get(node.id)?.[0]?.ip ?? '172.18.0.2';
  const engine =
    node.kind === 'proxy' ? node.engine : node.kind === 'database' ? node.engine : 'app';

  const stamp = (at: number) => parts(at);
  /** One log line in the engine's own format. */
  const write = (
    level: Level,
    message: string,
    extra: Record<string, unknown> = {},
    logger?: string,
  ): void => {
    lines.push(formatLine(engine, level, message, advance(), extra, logger));
  };

  const proxy = node.kind === 'proxy' ? node : null;
  const failures: { request: TraceRequest; route: ProxyRoute | null; failure: Failure }[] = [];
  for (const { request, route } of dependenciesOf(graph, node)) {
    const found = failureOf(graph, request);
    if (found !== null) failures.push({ request, route, failure: found });
  }

  // nginx resolves upstream names while it loads the configuration, so a name it can't find stops it before it starts.
  const unresolved = failures.find(({ failure }) => failure.kind === 'dns');
  if (proxy !== null && proxy.engine === 'nginx' && unresolved !== undefined) {
    const { failure } = unresolved;
    const p = stamp(advance());
    return [
      `${p.slashDate} ${p.time} [emerg] 1#1: host not found in upstream "${failure.host}:${String(failure.port)}" in /etc/nginx/conf.d/default.conf:${String(2 + (hash(failure.host) % 20))}`,
    ];
  }

  // The generated config points at certbot's files, so one failed issuance keeps nginx from starting at all.
  const nginxMissingCertificate =
    proxy !== null && proxy.engine === 'nginx'
      ? (acmeSuccessAndFailure(proxy, graph).find(({ error }) => error !== null)?.host ?? null)
      : null;

  switch (engine) {
    case 'caddy':
      write('info', 'using config from file', { file: '/etc/caddy/Caddyfile' });
      write('info', 'adapted config to JSON', { adapter: 'caddyfile' });
      write(
        'info',
        'started background certificate maintenance',
        { cache: `0xc000${hex(node.id, 6)}` },
        'tls.cache.maintenance',
      );
      write('info', 'serving initial configuration');
      break;
    case 'nginx':
    case 'ingress': {
      write('notice', 'using the "epoll" event method');
      write('notice', 'nginx/1.27.0');
      if (nginxMissingCertificate === null) {
        write('notice', 'start worker processes');
        write('notice', `start worker process ${String(29 + (hash(node.id) % 4))}`);
      }
      break;
    }
    case 'traefik':
      write('info', 'Configuration loaded from flags.');
      write('info', 'Traefik version 3.1.0 built on 2024-08-01');
      break;
    case 'cloudflared':
      lines.push(
        `${stamp(advance()).date}T${stamp(ms).time}Z INF Registered tunnel connection connIndex=0 location=fra03 protocol=quic`,
      );
      break;
    case 'postgres':
      write(
        'info',
        `starting PostgreSQL ${node.kind === 'database' ? node.version : '16'} on x86_64-pc-linux-musl`,
      );
      for (const listen of node.listen) {
        write('info', `listening on IPv4 address "${listen.address}", port ${String(listen.port)}`);
      }
      write('info', 'database system is ready to accept connections');
      break;
    case 'mysql':
      write(
        'info',
        `/usr/sbin/mysqld: ready for connections. Version: '${node.kind === 'database' ? node.version : '8.4'}'  socket: '/var/run/mysqld/mysqld.sock'  port: ${String(node.listen[0]?.port ?? 3306)}  MySQL Community Server - GPL.`,
      );
      break;
    case 'redis':
      write('info', 'Server initialized');
      write('info', 'Ready to accept connections tcp');
      break;
    case 'mongo':
      write('info', 'Waiting for connections', {});
      break;
    case 'app':
      for (const listen of node.listen) {
        const address = listen.address === '::' ? '[::]' : listen.address;
        lines.push(`listening on ${address}:${String(listen.port)}`);
      }
      break;
  }

  if (cycle !== null) return lines;

  if (proxy !== null) {
    const results = acmeSuccessAndFailure(proxy, graph);
    for (const { host, error } of results) {
      const parsed = error === null ? null : splitAcmeError(error);
      if (proxy.engine === 'caddy') {
        write('info', 'obtaining certificate', { identifier: host }, 'tls.obtain');
        if (parsed === null) {
          write(
            'info',
            'certificate obtained successfully',
            { identifier: host, issuer: 'acme-v02.api.letsencrypt.org-directory' },
            'tls.obtain',
          );
        } else {
          write(
            'error',
            'could not get certificate from issuer',
            {
              identifier: host,
              issuer: 'acme-v02.api.letsencrypt.org-directory',
              error: `HTTP ${String(parsed.status)} urn:ietf:params:acme:error:${parsed.type} - ${parsed.detail}`,
            },
            'tls.obtain',
          );
        }
      } else if (proxy.engine === 'nginx') {
        // nginx has no ACME client; certbot runs beside it and prints to the same container's output.
        lines.push(`Requesting a certificate for ${host}`);
        if (parsed === null) {
          lines.push(
            'Successfully received certificate.',
            `Certificate is saved at: /etc/letsencrypt/live/${host}/fullchain.pem`,
          );
        } else {
          lines.push(
            'Certbot failed to authenticate some domains (authenticator: standalone). The Certificate Authority reported these problems:',
            `  Domain: ${host}`,
            `  Type:   ${parsed.type}`,
            `  Detail: ${parsed.detail}`,
            '',
            'Hint: The Certificate Authority failed to download the challenge files from the temporary standalone webserver started by Certbot on port 80. Ensure that the listed domains point to this machine and that it can accept inbound connections from the internet.',
          );
        }
      } else if (proxy.engine === 'traefik') {
        if (parsed === null) {
          write('info', `Certificates obtained for domains [${host}]`, {
            providerName: 'letsencrypt.acme',
          });
        } else {
          write('error', `Unable to obtain ACME certificate for domains "${host}"`, {
            error: `unable to generate a certificate for the domains [${host}]: error: one or more domains had a problem:\n[${host}] acme: error: ${String(parsed.status)} :: urn:ietf:params:acme:error:${parsed.type} :: ${parsed.detail}, url: \n`,
            providerName: 'letsencrypt.acme',
          });
        }
      }
    }
  }

  if (nginxMissingCertificate !== null) {
    const p = stamp(advance());
    lines.push(
      `${p.slashDate} ${p.time} [emerg] 1#1: cannot load certificate "/etc/letsencrypt/live/${nginxMissingCertificate}/fullchain.pem": BIO_new_file() failed (SSL: error:80000002:system library::No such file or directory:calling fopen(/etc/letsencrypt/live/${nginxMissingCertificate}/fullchain.pem, r) error:10000080:BIO routines::no such file)`,
    );
    return lines;
  }

  for (const { request, route, failure } of failures) {
    const client = `203.0.113.${String(1 + (hash(`${node.id}:client`) % 250))}`;
    const clientPort = 40000 + (hash(`${request.target}:port`) % 20000);
    advance(60_000);
    if (proxy === null) {
      lines.push(failure.symptom);
      continue;
    }
    const siteName = route === null || route.host === '' ? '_' : route.host;
    const message = goError(failure, own, 30000 + (hash(`${request.target}:own`) % 20000));
    if (proxy.engine === 'caddy') {
      write(
        'error',
        message,
        {
          request: {
            remote_ip: client,
            remote_port: String(clientPort),
            client_ip: client,
            proto: 'HTTP/2.0',
            method: 'GET',
            host: siteName === '_' ? own : siteName,
            uri: route?.pathPrefix ?? '/',
          },
          duration: Number(((hash(request.target) % 900) / 10000 + 0.0004).toFixed(6)),
          status: 502,
          err_id: hex(`${node.id}:${request.target}`, 8),
          err_trace: 'reverseproxy.statusError (reverseproxy.go:1269)',
        },
        'http.log.error',
      );
    } else if (proxy.engine === 'nginx' && failure.kind !== 'dns') {
      const at = ms;
      const p = stamp(at);
      sequence += 1;
      lines.push(
        `${p.slashDate} ${p.time} [error] 29#29: *${String(sequence)} ${NGINX_ERRORS[failure.kind]}, client: ${client}, server: ${siteName}, request: "GET ${route?.pathPrefix ?? '/'} HTTP/1.1", upstream: "${upstreamUrl(failure)}", host: "${siteName === '_' ? own : siteName}"`,
      );
    } else if (proxy.engine === 'traefik') {
      write(
        'error',
        `'${failure.kind === 'timeout' ? '504 Gateway Timeout' : '502 Bad Gateway'}' caused by: ${message}`,
      );
    }
  }

  for (const event of options.simEvents ?? []) {
    if (event.at?.type !== 'service' || event.at.id !== node.id) continue;
    ms = Math.max(ms, EPOCH) + event.t * 1000;
    const text =
      event.kind === 'chaos'
        ? `exited with code 137 (${event.text})`
        : event.kind === 'deploy'
          ? `deploy: ${event.text}`
          : event.text;
    write(event.kind === 'chaos' ? 'error' : 'info', text);
  }
  return lines;
}

/** Splits `--tail N`, `--tail=N` (and `-n N` for docker) from the other words. */
export function splitTail(args: string[], short: boolean): { tail: number | null; rest: string[] } {
  const rest: string[] = [];
  let tail: number | null = null;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    if (arg === '--tail' || (short && arg === '-n')) tail = Number(args[(index += 1)]);
    else if (arg.startsWith('--tail=')) tail = Number(arg.slice('--tail='.length));
    else rest.push(arg);
  }
  return { tail: tail !== null && Number.isInteger(tail) && tail >= 0 ? tail : null, rest };
}
