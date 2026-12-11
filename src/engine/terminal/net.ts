import { cidrContains, parseIpv4 } from '../net/ipv4';
import { CLOUDFLARE_IPV4_RANGES } from '../net/cloudflare';
import { trace } from '../reachability/trace';
import type { InfraGraph } from '../model/types';
import { answerFor, dnsFailure } from './dns';
import { hash } from './format';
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

const PORT_NAMES: Record<number, string> = {
  22: 'ssh',
  80: 'http',
  443: 'https',
  3306: 'mysql',
  5432: 'postgresql',
  6379: 'redis',
};

const NC_VALUE_FLAGS = new Set(['-w', '-p', '-s', '-i']);

export function nc(ctx: TerminalContext, args: string[]): TerminalResult {
  const positional: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    if (NC_VALUE_FLAGS.has(arg)) index += 1;
    else if (!arg.startsWith('-')) positional.push(arg);
  }
  const [host, portText] = positional;
  const port = Number(portText);
  if (host === undefined || !Number.isInteger(port) || port < 1 || port > 65535) {
    return failure(
      'Usage: nc -zv <host> <port>',
      'nc needs a host and a port to test, e.g. nc -zv db-1 5432.',
    );
  }
  const loopback = host === 'localhost' || host.startsWith('127.');
  if (loopback && currentHost(ctx) !== null) {
    if (loopbackTarget(ctx, port) !== null || port === 22) {
      return output(
        `Connection to ${host} ${String(port)} port [tcp/${PORT_NAMES[port] ?? '*'}] succeeded!`,
      );
    }
    return failure(
      `nc: connect to ${host} port ${String(port)} (tcp) failed: Connection refused`,
      `Nothing on this server listens on 127.0.0.1:${String(port)}: ss -tlnp shows what does.`,
    );
  }
  const request = { source: traceSourceOf(ctx), target: `tcp://${host}:${String(port)}` };
  const result = trace(ctx.project.graph, request);
  if (result.outcome.kind === 'reached') {
    return output(
      `Connection to ${host} ${String(port)} port [tcp/${PORT_NAMES[port] ?? '*'}] succeeded!`,
    );
  }
  const text = result.outcome.kind === 'blocked' ? result.outcome.symptom : whyOf(result);
  return failure(text, whyOf(result), request);
}

/** Where a ping to `ip` would get an answer, or `null` when nothing in the project owns the address. */
function pingOwner(ctx: TerminalContext, graph: InfraGraph, ip: string): string | null {
  if (ip.startsWith('127.')) return 'this machine';
  if (CLOUDFLARE_IPV4_RANGES.some((range) => cidrContains(range, ip))) return 'Cloudflare';
  const own = currentHost(ctx);
  for (const host of graph.hosts) {
    if (host.publicIp === ip) return host.name;
    if (host.interfaces.some((iface) => iface.ip === ip)) {
      // Private addresses only exist on the network they belong to.
      const shared = own?.interfaces.some((mine) =>
        host.interfaces.some((theirs) => theirs.networkId === mine.networkId),
      );
      if (shared === true || own?.id === host.id) return host.name;
    }
  }
  return null;
}

export function ping(ctx: TerminalContext, args: string[]): TerminalResult {
  let count = 4;
  const positional: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    if (arg === '-c') count = Math.min(10, Math.max(1, Number(args[(index += 1)]) || 4));
    else if (!arg.startsWith('-')) positional.push(arg);
  }
  const [name] = positional;
  if (name === undefined) {
    return failure('Usage: ping [-c count] <host>', 'ping needs a host name or an IPv4 address.');
  }
  const graph = ctx.project.graph;
  let ip: string | null;
  if (parseIpv4(name) !== null) {
    ip = name;
  } else {
    const answer = answerFor(graph, name);
    if (answer.status !== 'NOERROR' || answer.addresses.length === 0) {
      return dnsFailure(ctx, name.toLowerCase(), `ping: ${name}: Name or service not known`);
    }
    ip = answer.addresses[0] ?? null;
  }
  if (ip === null) return failure(`ping: ${name}: Name or service not known`, 'No address.');
  const label = ip === name ? ip : `${name} (${ip})`;
  const lines = [`PING ${label} 56(84) bytes of data.`];
  const owner = pingOwner(ctx, graph, ip);
  if (owner === null) {
    lines.push(
      '',
      `--- ${name} ping statistics ---`,
      `${String(count)} packets transmitted, 0 received, 100% packet loss, time ${String((count - 1) * 1000 + 7)}ms`,
    );
    const request = { source: traceSourceOf(ctx), target: `tcp://${ip}:22` };
    return failure(
      lines.join('\n'),
      `No answer from ${ip}: no server, load balancer or Cloudflare address in this project owns it, or it is a private address on a network ${currentHost(ctx) === null ? 'your laptop is not on' : 'this server is not attached to'}. ICMP is not governed by the firewall rules in the model: ping is answered whenever the address belongs to something reachable, so a missing answer means the address is wrong (the trace of a TCP port shows where a real connection would stop).`,
      request,
    );
  }
  const times: number[] = [];
  for (let sequence = 1; sequence <= count; sequence += 1) {
    const time = 12 + (hash(`${ip}:${String(sequence)}`) % 90) / 10;
    times.push(time);
    lines.push(
      `64 bytes from ${label}: icmp_seq=${String(sequence)} ttl=${owner === 'this machine' ? '64' : '57'} time=${time.toFixed(1)} ms`,
    );
  }
  const average = times.reduce((sum, time) => sum + time, 0) / times.length;
  lines.push(
    '',
    `--- ${name} ping statistics ---`,
    `${String(count)} packets transmitted, ${String(count)} received, 0% packet loss, time ${String((count - 1) * 1001)}ms`,
    `rtt min/avg/max/mdev = ${Math.min(...times).toFixed(3)}/${average.toFixed(3)}/${Math.max(...times).toFixed(3)}/0.412 ms`,
  );
  return output(lines.join('\n'));
}
