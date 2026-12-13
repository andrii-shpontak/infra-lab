import type { HopLayer, InfraGraph, TraceHop, TraceLocation, TraceResult } from '../../engine';
import { nodeLabel } from '../../engine';
import { locationKey } from '../tracePath';

export const REVEAL_AFTER = 3;
export const WRONG_PENALTY = 10;
export const HINT_PENALTY = 15;
export const AUDIT_PENALTY = 10;

export interface DiagnosisState {
  enabled: boolean;
  wrong: number;
  auditShown: boolean;
  diagnosed: string[];
  attempts: Record<string, number>;
}

export type GuessKind = 'correct' | 'passes' | 'unreached';

export function initialDiagnosis(enabled: boolean): DiagnosisState {
  return { enabled, wrong: 0, auditShown: false, diagnosed: [], attempts: {} };
}

export function firstFailIndex(hops: readonly TraceHop[]): number {
  return hops.findIndex((hop) => hop.status === 'fail');
}

/** Moving the failure to another place or layer changes the key, so a fix always asks again. */
export function failureKey(result: TraceResult): string | null {
  if (result.outcome.kind !== 'blocked') return null;
  const hop = result.hops[firstFailIndex(result.hops)];
  if (!hop) return null;
  return `${hop.layer}|${hop.at === null ? 'none' : locationKey(hop.at)}|${hop.title}`;
}

export type GuessVerdict =
  { kind: 'correct' } | { kind: 'passes'; titles: string[] } | { kind: 'unreached' };

export function classifyGuess(hops: readonly TraceHop[], layer: HopLayer): GuessVerdict {
  if (hops[firstFailIndex(hops)]?.layer === layer) return { kind: 'correct' };
  const titles = hops
    .filter((hop) => hop.layer === layer && hop.status !== 'fail')
    .map((hop) => hop.title);
  return titles.length > 0 ? { kind: 'passes', titles } : { kind: 'unreached' };
}

const LAYER_ORDER: readonly HopLayer[] = [
  'dns',
  'cdn',
  'routing',
  'cloud-firewall',
  'load-balancer',
  'tunnel',
  'host-firewall',
  'listener',
  'docker-publish',
  'ingress',
  'k8s-service',
  'network-policy',
  'proxy',
  'docker-dns',
  'docker-network',
  'container',
];

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** Layers continue past the failing one, so the failing layer is not always the last option. */
export function guessLayers(graph: InfraGraph, result: TraceResult): HopLayer[] {
  const layers = new Set<HopLayer>(result.hops.map((hop) => hop.layer));
  layers.delete('client');
  for (const layer of [
    'routing',
    'cloud-firewall',
    'host-firewall',
    'listener',
    'docker-publish',
    'proxy',
    'docker-dns',
    'docker-network',
    'container',
  ] as const) {
    layers.add(layer);
  }
  if (result.target !== null && !IPV4.test(result.target.host)) layers.add('dns');
  if (
    graph.dnsZones.some(
      (zone) => zone.provider === 'cloudflare' || zone.records.some((record) => record.proxied),
    )
  ) {
    layers.add('cdn');
  }
  if (graph.nodes.some((node) => node.kind === 'proxy' && node.engine === 'cloudflared')) {
    layers.add('tunnel');
  }
  if (graph.hosts.some((host) => host.kind === 'load-balancer')) layers.add('load-balancer');
  if (graph.hosts.some((host) => host.kind === 'kubernetes-cluster')) {
    layers.add('k8s-service');
    layers.add('network-policy');
    layers.add('ingress');
  }
  return LAYER_ORDER.filter((layer) => layers.has(layer));
}

export function isDiagnosed(state: DiagnosisState, key: string): boolean {
  return state.diagnosed.includes(key);
}

export function isRevealed(state: DiagnosisState, key: string): boolean {
  return (state.attempts[key] ?? 0) >= REVEAL_AFTER;
}

export function applyGuess(state: DiagnosisState, key: string, kind: GuessKind): DiagnosisState {
  if (isDiagnosed(state, key)) return state;
  if (kind === 'correct') return { ...state, diagnosed: [...state.diagnosed, key] };
  const attempts = (state.attempts[key] ?? 0) + 1;
  return {
    ...state,
    wrong: state.wrong + 1,
    attempts: { ...state.attempts, [key]: attempts },
    diagnosed: attempts >= REVEAL_AFTER ? [...state.diagnosed, key] : state.diagnosed,
  };
}

export function scoreOf(state: DiagnosisState, hints: number): number {
  const penalty =
    WRONG_PENALTY * state.wrong + HINT_PENALTY * hints + (state.auditShown ? AUDIT_PENALTY : 0);
  return Math.max(0, 100 - penalty);
}

export function scoreBreakdown(state: DiagnosisState, hints: number): string {
  const parts: string[] = [];
  if (state.wrong > 0)
    parts.push(`${String(state.wrong)} wrong ${state.wrong === 1 ? 'guess' : 'guesses'}`);
  if (hints > 0) parts.push(`${String(hints)} ${hints === 1 ? 'hint' : 'hints'}`);
  if (state.auditShown) parts.push('audit shown');
  return parts.length === 0 ? 'no penalties' : parts.join(' · ');
}

export function locationName(graph: InfraGraph, at: TraceLocation): string {
  switch (at.type) {
    case 'service': {
      const node = graph.nodes.find((n) => n.id === at.id);
      return node ? nodeLabel(graph, node) : at.id;
    }
    case 'host':
      return graph.hosts.find((h) => h.id === at.id)?.name ?? at.id;
    case 'network':
      return graph.networks.find((n) => n.id === at.id)?.name ?? at.id;
    case 'dnsZone':
      return graph.dnsZones.find((z) => z.id === at.id)?.domain ?? at.id;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** Stored data is untrusted: anything malformed falls back to a clean state. */
export function parseDiagnosis(raw: unknown, defaultEnabled: boolean): DiagnosisState {
  if (!isRecord(raw)) return initialDiagnosis(defaultEnabled);
  const { enabled, wrong, auditShown, diagnosed, attempts } = raw;
  const counts: Record<string, number> = {};
  if (isRecord(attempts)) {
    for (const [key, value] of Object.entries(attempts)) {
      if (typeof value === 'number' && Number.isInteger(value) && value > 0) counts[key] = value;
    }
  }
  return {
    enabled: typeof enabled === 'boolean' ? enabled : defaultEnabled,
    wrong: typeof wrong === 'number' && Number.isInteger(wrong) && wrong > 0 ? wrong : 0,
    auditShown: auditShown === true,
    diagnosed: Array.isArray(diagnosed)
      ? diagnosed.filter((key): key is string => typeof key === 'string')
      : [],
    attempts: counts,
  };
}

export function parseBestScores(raw: unknown): Record<string, number> {
  const scores: Record<string, number> = {};
  if (!isRecord(raw)) return scores;
  for (const [id, value] of Object.entries(raw)) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) scores[id] = value;
  }
  return scores;
}

/** Returns the same object when the score does not beat the stored one. */
export function withBestScore(
  scores: Record<string, number>,
  id: string,
  score: number,
): Record<string, number> {
  const best = scores[id];
  return best !== undefined && best >= score ? scores : { ...scores, [id]: score };
}
