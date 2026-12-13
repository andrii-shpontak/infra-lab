import type { EnvironmentId, HostId, LabProject } from '../model/types';
import type { TimelineEvent } from '../simulation/types';
import type { TraceRequest, TraceResult, TraceSource } from '../reachability/types';

export type TerminalVantage = { kind: 'laptop' } | { kind: 'host'; hostId: HostId };

export interface TerminalContext {
  project: LabProject;
  vantage: TerminalVantage;
  laptopIp: string;
  /** The environment the user is looking at: `kubectl -n` defaults and `docker compose ps` follow it. */
  environmentId: EnvironmentId | null;
  /** Events of the running simulation; `docker logs` appends the ones about its service. */
  simEvents?: readonly TimelineEvent[] | null;
}

export interface TerminalResult {
  /** Plain text; a failure ends with a `# why:` line. */
  output: string;
  /** Set when the command ended in an error; `trace` is the request that shows the failing hop, if any. */
  failure: { trace: TraceRequest | null } | null;
  /** `clear` empties the screen instead of printing. */
  clear: boolean;
}

export const traceSourceOf = (ctx: TerminalContext): TraceSource =>
  ctx.vantage.kind === 'laptop'
    ? { kind: 'laptop', ip: ctx.laptopIp }
    : { kind: 'host', hostId: ctx.vantage.hostId };

export function currentHost(
  ctx: TerminalContext,
): TerminalContext['project']['graph']['hosts'][number] | null {
  const { vantage } = ctx;
  if (vantage.kind === 'laptop') return null;
  return ctx.project.graph.hosts.find((host) => host.id === vantage.hostId) ?? null;
}

export const output = (text: string): TerminalResult => ({
  output: text,
  failure: null,
  clear: false,
});

/** Every error ends with the engine's explanation, so the terminal never just says "failed". */
export function failure(
  text: string,
  why: string,
  trace: TraceRequest | null = null,
): TerminalResult {
  const body = text === '' ? '' : `${text}\n`;
  return { output: `${body}# why: ${why}`, failure: { trace }, clear: false };
}

/** The last failing hop says what stopped the request; without one the client-side symptom has to do. */
export function whyOf(result: TraceResult): string {
  if (result.outcome.kind === 'invalid') return result.outcome.reason;
  const hop = [...result.hops].reverse().find((candidate) => candidate.status === 'fail');
  if (hop === undefined) {
    return result.outcome.kind === 'blocked' ? result.outcome.symptom : 'The request was answered.';
  }
  return `${hop.title}. ${hop.detail}${hop.fix === null ? '' : ` Fix: ${hop.fix}`}`;
}
