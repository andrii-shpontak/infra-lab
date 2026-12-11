import type { HostId, NodeId, ServiceSample, Simulation } from '../../engine';

export type Tone = 'ok' | 'warn' | 'bad';

export interface LiveStats {
  services: ReadonlyMap<NodeId, ServiceSample>;
  downHosts: ReadonlySet<HostId>;
}

export function liveStatsOf(sim: Simulation, downHosts: readonly HostId[]): LiveStats {
  const last = sim.samples[sim.samples.length - 1];
  return {
    services: new Map((last?.services ?? []).map((sample) => [sample.nodeId, sample])),
    downHosts: new Set(downHosts),
  };
}

export function liveBadge(sample: ServiceSample): { text: string; tone: Tone } {
  const text = `${String(Math.round(sample.rps))} rps · ${String(Math.round(sample.cpuPercent))}% CPU · ${String(sample.healthy)}/${String(sample.instances)}`;
  if (sample.healthy === 0 || sample.cpuPercent >= 90) return { text, tone: 'bad' };
  if (sample.healthy < sample.instances || sample.cpuPercent >= 70) return { text, tone: 'warn' };
  return { text, tone: 'ok' };
}

export const TONE_TEXT: Record<Tone, string> = {
  ok: 'text-emerald-300',
  warn: 'text-amber-300',
  bad: 'text-red-400',
};

export const TONE_BORDER: Record<Tone, string> = {
  ok: 'border-emerald-500/50',
  warn: 'border-amber-400/70',
  bad: 'border-red-500/80',
};

const BASE_WIDTH = 1.75;
const MAX_WIDTH = 8;

/** Logarithmic, so 10 rps and 1000 rps are both visibly different from idle. */
export function edgeWidth(rps: number): number {
  if (!(rps > 0)) return BASE_WIDTH;
  return Math.min(MAX_WIDTH, BASE_WIDTH + Math.log10(1 + rps) * 1.6);
}

/** A database has no sample of its own, so its edge carries what the calling service serves. */
export function edgeRps(stats: LiveStats, sourceId: NodeId, targetId: NodeId): number | null {
  return (stats.services.get(targetId) ?? stats.services.get(sourceId))?.rps ?? null;
}
