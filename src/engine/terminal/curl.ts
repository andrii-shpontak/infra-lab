import { parseTarget } from '../reachability/target';
import { symptomText } from '../reachability/symptoms';
import { trace } from '../reachability/trace';
import type { ParsedTarget, TraceRequest, TraceResult } from '../reachability/types';
import { parseIpv4 } from '../net/ipv4';
import { answerFor } from './dns';
import { loopbackTarget } from './host';
import {
  currentHost,
  failure,
  output,
  traceSourceOf,
  whyOf,
  type TerminalContext,
  type TerminalResult,
} from './types';

interface Flags {
  verbose: boolean;
  head: boolean;
  silent: boolean;
  follow: boolean;
}

const SHORT: Record<string, keyof Flags | 'ignored'> = {
  v: 'verbose',
  I: 'head',
  s: 'silent',
  L: 'follow',
  k: 'ignored',
  i: 'ignored',
  S: 'ignored',
};
const LONG: Record<string, keyof Flags | 'ignored'> = {
  '--verbose': 'verbose',
  '--head': 'head',
  '--silent': 'silent',
  '--location': 'follow',
  '--insecure': 'ignored',
  '--include': 'ignored',
};

const STATUS_TEXT: Record<number, string> = {
  200: 'OK',
  301: 'Moved Permanently',
  403: 'Forbidden',
  502: 'Bad Gateway',
  503: 'Service Temporarily Unavailable',
};

type Answer =
  | { kind: 'curl'; code: number }
  | { kind: 'http'; status: number; text: string; note: string | null }
  | { kind: 'edge'; status: number; text: string }
  | { kind: 'loop' }
  | { kind: 'raw' };

function classify(symptom: string): Answer {
  const curlError = /^curl: \((\d+)\)/.exec(symptom);
  if (curlError?.[1] !== undefined) return { kind: 'curl', code: Number(curlError[1]) };
  const http = /^HTTP\/1\.1 (\d{3}) ([^(]+?)(?: \((.*)\))?$/.exec(symptom);
  if (http?.[1] !== undefined && http[2] !== undefined) {
    return { kind: 'http', status: Number(http[1]), text: http[2], note: http[3] ?? null };
  }
  const edge = /^Error (\d+): (.*)$/.exec(symptom);
  if (edge?.[1] !== undefined && edge[2] !== undefined) {
    return { kind: 'edge', status: Number(edge[1]), text: edge[2] };
  }
  return symptom.startsWith('ERR_TOO_MANY_REDIRECTS') ? { kind: 'loop' } : { kind: 'raw' };
}

const withScheme = (url: string): string =>
  /^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `http://${url}`;

const HTTP_TO_HTTPS_PORT: Readonly<Record<number, number>> = { 80: 443, 8080: 8443 };
const REDIRECT_HOP = /answers 301 to https:\/\//;

/** Name resolution and the first connection attempt, as `curl -v` prints them. */
function tryingLines(host: string, ip: string | null, port: number): string[] {
  if (ip === null) return [];
  const resolved =
    parseIpv4(host) === null
      ? [`* Host ${host}:${String(port)} was resolved.`, '* IPv6: (none)', `* IPv4: ${ip}`]
      : [];
  return [...resolved, `*   Trying ${ip}:${String(port)}...`];
}

function connectLines(host: string, ip: string | null, port: number, tls: boolean): string[] {
  const lines = [
    ...tryingLines(host, ip, port),
    `* Connected to ${host} (${ip ?? 'unknown'}) port ${String(port)}`,
  ];
  if (tls) {
    lines.push(
      '* ALPN: curl offers h2,http/1.1',
      '* TLSv1.3 (OUT), TLS handshake, Client hello (1):',
      '* SSL connection using TLSv1.3 / TLS_AES_256_GCM_SHA384',
    );
  }
  return lines;
}

const requestLines = (flags: Flags, host: string, path: string): string[] => [
  `> ${flags.head ? 'HEAD' : 'GET'} ${path} HTTP/1.1`,
  `> Host: ${host}`,
  '> User-Agent: curl/8.5.0',
  '> Accept: */*',
  '>',
];

const responseLines = (flags: Flags, status: string, extra: string[] = []): string[] =>
  flags.verbose ? [...[status, ...extra].map((line) => `< ${line}`), '<'] : [status, ...extra];

function parseFlags(args: string[]): { flags: Flags; url: string | undefined } | string {
  const flags: Flags = { verbose: false, head: false, silent: false, follow: false };
  let url: string | undefined;
  for (const arg of args) {
    const names = arg.startsWith('--')
      ? [LONG[arg]]
      : arg.startsWith('-') && arg.length > 1
        ? Array.from(arg.slice(1), (letter) => SHORT[letter])
        : null;
    if (names === null) {
      url = arg;
      continue;
    }
    for (const name of names) {
      if (name === undefined) return arg;
      if (name !== 'ignored') flags[name] = true;
    }
  }
  return { flags, url };
}

export function curl(ctx: TerminalContext, args: string[]): TerminalResult {
  const parsedArgs = parseFlags(args);
  if (typeof parsedArgs === 'string') {
    return failure(
      `curl: option ${parsedArgs}: is unknown\ncurl: try 'curl --help' or 'curl --manual' for more information`,
      'This simulated curl understands -v, -I, -s, -k, -i, -S and -L, plus a URL.',
    );
  }
  const { flags, url } = parsedArgs;
  if (url === undefined) {
    return failure(
      "curl: try 'curl --help' or 'curl --manual' for more information",
      'curl needs a URL, e.g. curl -v https://app.example.com/.',
    );
  }
  const target = withScheme(url);
  const parsed = parseTarget(target);
  if (typeof parsed === 'string') {
    return failure(`curl: (3) URL rejected: ${parsed}`, `The URL could not be parsed: ${parsed}`);
  }
  if (parsed.scheme !== 'http' && parsed.scheme !== 'https') {
    return failure(
      `curl: (1) Protocol "${parsed.scheme}" not supported`,
      'curl here speaks HTTP and HTTPS only. To test a TCP port such as a database, use nc -zv <host> <port>.',
    );
  }

  const isLoopback = parsed.host === 'localhost' || parsed.host.startsWith('127.');
  if (isLoopback && currentHost(ctx) !== null) return curlLoopback(ctx, flags, parsed);

  const request: TraceRequest = { source: traceSourceOf(ctx), target };
  const result = trace(ctx.project.graph, request);
  return render(ctx, flags, request, result);
}

function curlLoopback(ctx: TerminalContext, flags: Flags, parsed: ParsedTarget): TerminalResult {
  const { host, port, path } = parsed;
  const tls = parsed.scheme === 'https';
  const node = loopbackTarget(ctx, port);
  const lines: string[] = [];
  if (node === null) {
    if (flags.verbose) lines.push(...tryingLines(host, '127.0.0.1', port));
    const error = symptomText('curl', 'refused', { host, ip: '127.0.0.1', port });
    if (flags.verbose)
      lines.push(
        `* connect to 127.0.0.1 port ${String(port)} failed: Connection refused`,
        '* Closing connection',
      );
    if (!flags.silent) lines.push(error);
    return failure(
      lines.join('\n'),
      `Nothing on this server listens on 127.0.0.1:${String(port)}: ss -tlnp shows what does. A container is reachable on localhost only through a published port.`,
    );
  }
  if (flags.verbose) {
    lines.push(...connectLines(host, '127.0.0.1', port, tls), ...requestLines(flags, host, path));
  }
  lines.push(
    ...responseLines(flags, 'HTTP/1.1 200 OK'),
    `# answered by ${node.name} through its published port`,
  );
  return output(lines.join('\n'));
}

function render(
  ctx: TerminalContext,
  flags: Flags,
  request: TraceRequest,
  result: TraceResult,
): TerminalResult {
  const { target } = result;
  if (result.outcome.kind === 'invalid' || target === null) {
    return failure(`curl: (3) URL rejected: ${whyOf(result)}`, whyOf(result), request);
  }
  const graph = ctx.project.graph;
  const { host } = target;
  const redirect = result.hops.some(
    (hop) => REDIRECT_HOP.test(hop.title) || hop.title.startsWith('Always Use HTTPS answers 301'),
  );
  const lines: string[] = [];
  const ip = parseIpv4(host) !== null ? host : (answerFor(graph, host).addresses[0] ?? null);

  let port = target.port;
  let tls = target.scheme === 'https';
  const { path } = target;
  if (redirect) {
    if (flags.verbose)
      lines.push(...connectLines(host, ip, port, tls), ...requestLines(flags, host, path));
    lines.push(
      ...responseLines(flags, 'HTTP/1.1 301 Moved Permanently', [
        `location: https://${host}${path}`,
      ]),
    );
    if (!flags.follow) {
      lines.push(
        '# note: the redirect is answered before your origin is asked; add -L to follow it.',
      );
      return output(lines.join('\n'));
    }
    port = HTTP_TO_HTTPS_PORT[port] ?? 443;
    tls = true;
    if (flags.verbose) lines.push(`* Issue another request to this URL: 'https://${host}${path}'`);
  }

  if (result.outcome.kind === 'reached') {
    if (flags.verbose)
      lines.push(...connectLines(host, ip, port, tls), ...requestLines(flags, host, path));
    lines.push(...responseLines(flags, 'HTTP/1.1 200 OK'));
    const reached = result.outcome.target;
    const served =
      reached.type === 'service'
        ? graph.nodes.find((node) => node.id === reached.id)?.name
        : graph.hosts.find((candidate) => candidate.id === reached.id)?.name;
    lines.push(`# answered by ${served ?? 'the target'}`);
    return output(lines.join('\n'));
  }

  const { symptom } = result.outcome;
  const answer = classify(symptom);
  const code = answer.kind === 'curl' ? answer.code : null;
  if (flags.verbose) {
    if (code === 6) {
      lines.push(`* Could not resolve host: ${host}`, '* Closing connection');
    } else if (code === 7 || code === 28) {
      lines.push(
        ...tryingLines(host, ip, port),
        `* connect to ${ip ?? host} port ${String(port)} failed: Connection ${code === 28 ? 'timed out' : 'refused'}`,
        '* Closing connection',
      );
    } else {
      lines.push(...connectLines(host, ip, port, tls));
      if (answer.kind !== 'curl') lines.push(...requestLines(flags, host, path));
    }
  }
  switch (answer.kind) {
    case 'http':
      lines.push(
        ...responseLines(
          flags,
          `HTTP/1.1 ${String(answer.status)} ${STATUS_TEXT[answer.status] ?? answer.text}`,
        ),
      );
      if (answer.note !== null) lines.push(`# (${answer.note})`);
      break;
    case 'edge':
      lines.push(
        ...responseLines(flags, `HTTP/2 ${String(answer.status)}`, ['server: cloudflare']),
        `# Cloudflare error ${String(answer.status)}: ${answer.text}`,
      );
      break;
    case 'loop':
      if (flags.follow) lines.push('curl: (47) Maximum (50) redirects followed');
      else {
        lines.push(
          ...responseLines(flags, 'HTTP/1.1 301 Moved Permanently', [
            `location: https://${host}${path}`,
          ]),
        );
      }
      break;
    case 'curl':
      if (!flags.silent) lines.push(symptom);
      break;
    case 'raw':
      lines.push(symptom);
  }
  return failure(lines.join('\n'), whyOf(result), request);
}
