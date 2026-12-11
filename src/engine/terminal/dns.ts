import { fqdnOf, hostByEndpoint, resolveDnsName, zoneFor } from '../graph/derived';
import type { InfraGraph } from '../model/types';
import { parseIpv4 } from '../net/ipv4';
import { trace } from '../reachability/trace';
import { hash } from './format';
import {
  failure,
  output,
  traceSourceOf,
  whyOf,
  type TerminalContext,
  type TerminalResult,
} from './types';

export interface DnsRecordLine {
  name: string;
  ttl: number;
  type: 'A' | 'AAAA' | 'CNAME' | 'TXT';
  value: string;
}

export interface DnsAnswer {
  status: 'NOERROR' | 'NXDOMAIN' | 'SERVFAIL';
  records: DnsRecordLine[];
  /** What a client would connect to: the origin, or Cloudflare's edge for a proxied name. */
  addresses: string[];
  proxied: boolean;
  /** Set when the chain leaves this project's zones, so the lab cannot follow it. */
  external: boolean;
}

/** Cloudflare's proxy answers with its own addresses; these fall inside the ranges the model treats as Cloudflare. */
export function edgeAddresses(name: string): string[] {
  const seed = hash(name);
  return [
    `104.21.${String(seed % 256)}.${String((seed >>> 8) % 256)}`,
    `172.67.${String((seed >>> 16) % 256)}.${String((seed >>> 24) % 256)}`,
  ];
}

const normalize = (name: string): string =>
  (name.endsWith('.') ? name.slice(0, -1) : name).toLowerCase();

/** What `A` queries for `name` return, from the same zones the trace reads. */
export function answerFor(graph: InfraGraph, rawName: string): DnsAnswer {
  const name = normalize(rawName);
  const answer: DnsAnswer = {
    status: 'NOERROR',
    records: [],
    addresses: [],
    proxied: false,
    external: false,
  };
  const endpoint = hostByEndpoint(graph, name);
  if (endpoint !== null) {
    const ip = endpoint.publicIp ?? endpoint.interfaces[0]?.ip;
    if (ip !== undefined) {
      answer.records.push({ name, ttl: 60, type: 'A', value: ip });
      answer.addresses.push(ip);
    }
    return answer;
  }
  const resolution = resolveDnsName(graph, name);
  const { problem } = resolution;
  if (problem?.kind === 'nxdomain') return { ...answer, status: 'NXDOMAIN' };
  if (problem?.kind === 'cname-loop') return { ...answer, status: 'SERVFAIL' };

  answer.proxied = resolution.proxied;
  answer.external = problem?.kind === 'external';
  if (resolution.proxied) {
    answer.addresses = edgeAddresses(name);
    answer.records = answer.addresses.map((value) => ({ name, ttl: 300, type: 'A', value }));
    return answer;
  }
  for (const step of resolution.steps) {
    const type = step.record.type === 'CNAME' ? 'CNAME' : 'A';
    answer.records.push({
      name: step.fqdn,
      ttl: step.record.ttl === 1 ? 300 : step.record.ttl,
      type,
      value: step.record.value,
    });
  }
  answer.addresses = resolution.addresses;
  return answer;
}

/** The same request the trace panel would make for this name, so "Show in trace" lands on the DNS hop. */
export function dnsFailure(ctx: TerminalContext, name: string, text: string): TerminalResult {
  const request = { source: traceSourceOf(ctx), target: `http://${name}` };
  return failure(text, whyOf(trace(ctx.project.graph, request)), request);
}

const dot = (name: string): string => (name.endsWith('.') ? name : `${name}.`);
const resolverOf = (ctx: TerminalContext): string =>
  ctx.vantage.kind === 'laptop' ? '192.168.1.1' : '127.0.0.53';

const RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'TXT'] as const;
type RecordType = (typeof RECORD_TYPES)[number];
const isRecordType = (value: string): value is RecordType =>
  RECORD_TYPES.some((type) => type === value);

/** Types other than A are plain lookups of the zone's own records: nothing is followed or hidden. */
function recordsOfType(graph: InfraGraph, name: string, type: Exclude<RecordType, 'A'>) {
  const zone = zoneFor(graph, name);
  if (zone === null) return null;
  return zone.records
    .filter((record) => record.type === type && fqdnOf(zone, record) === name)
    .map((record): DnsRecordLine => ({
      name,
      ttl: record.ttl === 1 ? 300 : record.ttl,
      type,
      value: type === 'TXT' ? `"${record.value}"` : record.value,
    }));
}

export function dig(ctx: TerminalContext, args: string[]): TerminalResult {
  const short = args.includes('+short');
  const positional = args.filter((arg) => !arg.startsWith('+') && !arg.startsWith('@'));
  const typeArg = positional.find((arg) => isRecordType(arg.toUpperCase()));
  const name = positional.find((arg) => arg !== typeArg);
  if (name === undefined) {
    return output(
      ';; Usage: dig <name> [A|AAAA|CNAME|TXT] [+short]\n;; (dig with no name asks the root servers, which this lab does not simulate)',
    );
  }
  const type: RecordType =
    RECORD_TYPES.find((candidate) => candidate === typeArg?.toUpperCase()) ?? 'A';
  const graph = ctx.project.graph;
  const queried = normalize(name);

  let status: DnsAnswer['status'] = 'NOERROR';
  let records: DnsRecordLine[] = [];
  let note: string | null = null;
  if (type === 'A' || parseIpv4(queried) !== null) {
    if (parseIpv4(queried) !== null) {
      records = [{ name: queried, ttl: 0, type: 'A', value: queried }];
    } else {
      const answer = answerFor(graph, queried);
      status = answer.status;
      records = answer.records;
      if (answer.proxied) {
        note =
          'Proxied record: Cloudflare answers with its own edge addresses and hides the origin IP.';
      } else if (answer.external) {
        note = "The CNAME leaves this project's zones; the lab cannot follow it further.";
      }
    }
  } else {
    const found = recordsOfType(graph, queried, type);
    if (found === null) status = 'NXDOMAIN';
    else records = found;
  }

  const failed = status !== 'NOERROR';
  const lines: string[] = [];
  if (short) {
    lines.push(...records.map((record) => record.value));
  } else {
    const id = String(hash(`${queried}:${type}`) % 65536);
    lines.push(
      `; <<>> DiG 9.18.28-0ubuntu0.24.04.1-Ubuntu <<>> ${queried} ${type === 'A' ? '' : type}`.trimEnd(),
      ';; global options: +cmd',
      ';; Got answer:',
      `;; ->>HEADER<<- opcode: QUERY, status: ${status}, id: ${id}`,
      `;; flags: qr rd ra; QUERY: 1, ANSWER: ${String(records.length)}, AUTHORITY: 0, ADDITIONAL: 1`,
      '',
      ';; QUESTION SECTION:',
      `;${dot(queried)}\t\tIN\t${type}`,
    );
    if (records.length > 0) {
      lines.push('', ';; ANSWER SECTION:');
      for (const record of records) {
        lines.push(
          `${dot(record.name)}\t${String(record.ttl)}\tIN\t${record.type}\t${record.type === 'CNAME' ? dot(record.value) : record.value}`,
        );
      }
    }
    lines.push(
      '',
      `;; Query time: ${String(8 + (hash(queried) % 40))} msec`,
      `;; SERVER: ${resolverOf(ctx)}#53(${resolverOf(ctx)}) (UDP)`,
    );
    if (note !== null) lines.push(`;; ${note}`);
  }
  const text = lines.join('\n');
  if (failed) return dnsFailure(ctx, queried, text);
  if (status === 'NOERROR' && records.length === 0 && !short) {
    return output(
      `${text}\n;; (NOERROR with no answer: the name exists, but has no ${type} record)`,
    );
  }
  return output(text);
}

export function nslookup(ctx: TerminalContext, args: string[]): TerminalResult {
  const name = args.find((arg) => !arg.startsWith('-'));
  if (name === undefined) return output('Usage: nslookup <name>');
  const queried = normalize(name);
  const header = `Server:\t\t${resolverOf(ctx)}\nAddress:\t${resolverOf(ctx)}#53\n`;
  if (parseIpv4(queried) !== null)
    return output(`${header}\nName:\t${queried}\nAddress: ${queried}`);
  const answer = answerFor(ctx.project.graph, queried);
  if (answer.status !== 'NOERROR') {
    const reason = answer.status === 'NXDOMAIN' ? 'NXDOMAIN' : 'SERVFAIL';
    return dnsFailure(ctx, queried, `${header}\n** server can't find ${queried}: ${reason}`);
  }
  const lines = [header, 'Non-authoritative answer:'];
  for (const record of answer.records.filter((r) => r.type === 'CNAME')) {
    lines.push(`${record.name}\tcanonical name = ${dot(record.value)}`);
  }
  const final = answer.records.filter((r) => r.type === 'A').at(0)?.name ?? queried;
  lines.push(`Name:\t${final}`);
  for (const address of answer.addresses) lines.push(`Address: ${address}`);
  return output(lines.join('\n'));
}
