import { describe, expect, it } from 'vitest';
import type { ServiceSample, Simulation } from '../../engine';
import { edgeRps, edgeWidth, liveBadge, liveStatsOf } from './liveStats';

const sample = (patch: Partial<ServiceSample> = {}): ServiceSample => ({
  nodeId: 'api',
  rps: 42,
  cpuPercent: 73.4,
  instances: 3,
  healthy: 3,
  queue: 0,
  ...patch,
});

describe('liveBadge', () => {
  it('formats rps, CPU and healthy instances', () => {
    expect(liveBadge(sample()).text).toBe('42 rps · 73% CPU · 3/3');
  });

  it('is amber on a busy CPU or a missing instance', () => {
    expect(liveBadge(sample()).tone).toBe('warn');
    expect(liveBadge(sample({ cpuPercent: 20 })).tone).toBe('ok');
    expect(liveBadge(sample({ cpuPercent: 20, healthy: 2 })).tone).toBe('warn');
  });

  it('is red when saturated or nothing is healthy', () => {
    expect(liveBadge(sample({ cpuPercent: 95 })).tone).toBe('bad');
    expect(liveBadge(sample({ cpuPercent: 10, healthy: 0 })).tone).toBe('bad');
  });
});

describe('edgeWidth', () => {
  it('stays at the base width when idle or unknown', () => {
    expect(edgeWidth(0)).toBe(1.75);
    expect(edgeWidth(Number.NaN)).toBe(1.75);
  });

  it('grows with traffic up to a cap', () => {
    expect(edgeWidth(10)).toBeGreaterThan(edgeWidth(1));
    expect(edgeWidth(1000)).toBeGreaterThan(edgeWidth(10));
    expect(edgeWidth(5_000_000)).toBe(8);
  });
});

describe('liveStatsOf', () => {
  const sim: Simulation = {
    config: { environmentId: 'e', entry: 'http://x/', rps: 1, pattern: 'steady', seed: 1 },
    t: 2000,
    samples: [
      {
        t: 1,
        offered: 0,
        ok: 0,
        errors: { '500': 0, '502': 0, '503': 0, '504': 0, unreachable: 0 },
        p50: 0,
        p95: 0,
        services: [sample({ rps: 1 })],
        databases: [],
      },
      {
        t: 2,
        offered: 0,
        ok: 0,
        errors: { '500': 0, '502': 0, '503': 0, '504': 0, unreachable: 0 },
        p50: 0,
        p95: 0,
        services: [sample({ rps: 9 })],
        databases: [],
      },
    ],
    events: [],
    path: [],
    blockedBy: null,
  };

  it('reads the latest sample and the down hosts', () => {
    const stats = liveStatsOf(sim, ['h1']);
    expect(stats.services.get('api')?.rps).toBe(9);
    expect(stats.downHosts.has('h1')).toBe(true);
  });

  it('is empty before the first second', () => {
    expect(liveStatsOf({ ...sim, samples: [] }, []).services.size).toBe(0);
  });

  it('falls back to the caller rps for an edge into a database', () => {
    const stats = liveStatsOf(sim, []);
    expect(edgeRps(stats, 'api', 'db')).toBe(9);
    expect(edgeRps(stats, 'x', 'y')).toBeNull();
  });
});
