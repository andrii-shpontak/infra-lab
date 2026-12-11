import type { HopStatus, TraceLocation, TraceResult } from '../engine';

export const INTERNET_KEY = 'internet';

/** Same ids React Flow uses for topology nodes, so a key doubles as a node id there. */
export function locationKey(location: TraceLocation): string {
  return `${location.type === 'dnsZone' ? 'zone' : location.type}:${location.id}`;
}

export const linkKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

export interface PathHighlight {
  /** Worst hop status at each location on the path. */
  statuses: ReadonlyMap<string, HopStatus>;
  /** Pairs of consecutive locations, colored by the worse of the two. */
  links: ReadonlyMap<string, HopStatus>;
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
