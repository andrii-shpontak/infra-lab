import type { TraceRequest, TraceSource } from '../../engine';

export type SourceChoice = 'internet' | 'laptop' | `service:${string}` | `host:${string}`;

export interface TraceFormState {
  choice: SourceChoice;
  target: string;
  /** Only set when the request starts from a laptop. */
  laptopIp: string | null;
}

export function choiceOf(source: TraceSource): SourceChoice {
  if (source.kind === 'service') return `service:${source.nodeId}`;
  return source.kind === 'host' ? `host:${source.hostId}` : source.kind;
}

export function sourceFor(choice: SourceChoice, laptopIp: string): TraceSource {
  if (choice === 'internet') return { kind: 'internet' };
  if (choice === 'laptop') return { kind: 'laptop', ip: laptopIp };
  if (choice.startsWith('host:')) return { kind: 'host', hostId: choice.slice('host:'.length) };
  return { kind: 'service', nodeId: choice.slice('service:'.length) };
}

export function formFromRequest(request: TraceRequest | null): TraceFormState {
  if (request === null) return { choice: 'internet', target: '', laptopIp: null };
  return {
    choice: choiceOf(request.source),
    target: request.target,
    laptopIp: request.source.kind === 'laptop' ? request.source.ip : null,
  };
}
