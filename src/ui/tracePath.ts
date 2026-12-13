import type { HopLayer, HopStatus, TraceLocation, TraceResult } from '../engine';

export const INTERNET_KEY = 'internet';

/** Same ids React Flow uses for topology nodes, so a key doubles as a node id there. */
export function locationKey(location: TraceLocation): string {
  return `${location.type === 'dnsZone' ? 'zone' : location.type}:${location.id}`;
}

export const linkKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** `neutral` shows where the path runs without saying which hop fails. */
export type PathStatus = HopStatus | 'neutral';

export interface PathHighlight {
  /** Worst hop status at each location on the path. */
  statuses: ReadonlyMap<string, PathStatus>;
  /** Pairs of consecutive locations, colored by the worse of the two. */
  links: ReadonlyMap<string, PathStatus>;
}

export function neutralHighlight(highlight: PathHighlight): PathHighlight {
  const neutral = (map: ReadonlyMap<string, PathStatus>): Map<string, PathStatus> =>
    new Map([...map.keys()].map((key) => [key, 'neutral']));
  return { statuses: neutral(highlight.statuses), links: neutral(highlight.links) };
}

const RANK: Record<HopStatus, number> = { pass: 0, warn: 1, fail: 2 };

const worse = (a: HopStatus | undefined, b: HopStatus): HopStatus =>
  a === undefined || RANK[b] > RANK[a] ? b : a;

export function pathHighlight(result: TraceResult, withInternet: boolean): PathHighlight | null {
  const { source } = result.request;
  const path: string[] = [];
  const statuses = new Map<string, HopStatus>();
  if (withInternet && source.kind !== 'service' && source.kind !== 'host') {
    path.push(INTERNET_KEY);
    statuses.set(INTERNET_KEY, 'pass');
  }
  for (const hop of result.hops) {
    if (hop.at === null) continue;
    const key = locationKey(hop.at);
    statuses.set(key, worse(statuses.get(key), hop.status));
    if (path[path.length - 1] !== key) path.push(key);
  }
  if (path.length === 0) return null;

  const links = new Map<string, HopStatus>();
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1], path[i]];
    if (a === undefined || b === undefined || a === b) continue;
    const status = worse(statuses.get(a), statuses.get(b) ?? 'pass');
    links.set(linkKey(a, b), worse(links.get(linkKey(a, b)), status));
  }
  return { statuses, links };
}

export interface PacketStep {
  /** A topology node id, or `internet`. */
  key: string;
  status: HopStatus;
  /** The distinct layers of the hops folded into this stop, in path order. */
  layers: HopLayer[];
}

/** The stops of an animated packet: consecutive hops at one place become one stop. */
export function packetSteps(result: TraceResult, withInternet: boolean): PacketStep[] {
  const { source } = result.request;
  const steps: PacketStep[] = [];
  if (withInternet && source.kind !== 'service' && source.kind !== 'host') {
    steps.push({ key: INTERNET_KEY, status: 'pass', layers: [] });
  }
  // Hops without a place belong to the stop before them; ahead of the first stop they wait for it.
  let waiting: HopLayer[] = [];
  const add = (step: PacketStep, status: HopStatus, layers: HopLayer[]): void => {
    step.status = worse(step.status, status);
    for (const layer of layers) if (!step.layers.includes(layer)) step.layers.push(layer);
  };
  for (const hop of result.hops) {
    const last = steps[steps.length - 1];
    if (hop.at === null) {
      if (last) add(last, hop.status, [hop.layer]);
      else waiting.push(hop.layer);
      continue;
    }
    const key = locationKey(hop.at);
    if (last?.key === key) {
      add(last, hop.status, [hop.layer]);
      continue;
    }
    const step: PacketStep = { key, status: 'pass', layers: [] };
    add(step, hop.status, [...waiting, hop.layer]);
    waiting = [];
    steps.push(step);
  }
  return steps;
}

export const STATUS_COLOR: Record<HopStatus, string> = {
  pass: '#34d399',
  warn: '#fbbf24',
  fail: '#f87171',
};

export const STATUS_RING: Record<HopStatus, string> = {
  pass: 'border-emerald-400 ring-2 ring-emerald-400/70',
  warn: 'border-amber-400 ring-2 ring-amber-400/70',
  fail: 'border-red-400 ring-2 ring-red-400/70',
};

export const PATH_COLOR: Record<PathStatus, string> = { ...STATUS_COLOR, neutral: '#a78bfa' };

export const PATH_RING: Record<PathStatus, string> = {
  ...STATUS_RING,
  neutral: 'border-violet-400 ring-2 ring-violet-400/70',
};
