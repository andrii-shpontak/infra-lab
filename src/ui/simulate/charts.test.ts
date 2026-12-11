import { describe, expect, it } from 'vitest';
import type { SecondSample } from '../../engine';
import {
  tickLabel,
  areaPath,
  connectionsData,
  cpuData,
  latencyData,
  linePath,
  linearScale,
  niceMax,
  requestsData,
  rollingMedian,
  stackSeries,
  visibleEvents,
  visibleSamples,
  xDomain,
  yMax,
} from './charts';

const sample = (t: number, patch: Partial<SecondSample> = {}): SecondSample => ({
  t,
  offered: 10,
  ok: 10,
  errors: { '500': 0, '502': 0, '503': 0, '504': 0, unreachable: 0 },
  p50: 20,
  p95: 40,
  services: [],
  databases: [],
  ...patch,
});

describe('niceMax', () => {
  it('rounds up to 1, 2 or 5 times a power of ten', () => {
    expect(niceMax(0.3, 0)).toBe(0.5);
    expect(niceMax(7, 0)).toBe(10);
    expect(niceMax(130, 0)).toBe(200);
    expect(niceMax(210, 0)).toBe(500);
    expect(niceMax(1000, 0)).toBe(1000);
  });

  it('never goes below the minimum', () => {
    expect(niceMax(3, 100)).toBe(100);
    expect(niceMax(0, 0)).toBe(1);
  });
});

describe('linearScale', () => {
  it('maps the domain onto the range, including an inverted range', () => {
    const y = linearScale(0, 100, 80, 0);
    expect(y(0)).toBe(80);
    expect(y(100)).toBe(0);
    expect(y(50)).toBe(40);
  });

  it('does not divide by zero on an empty domain', () => {
    expect(linearScale(5, 5, 10, 20)(5)).toBe(10);
  });
});

describe('xDomain', () => {
  it('starts at zero until the window is full, then scrolls', () => {
    expect(xDomain(30, 120)).toEqual([0, 120]);
    expect(xDomain(200, 120)).toEqual([80, 200]);
  });
});

describe('linePath', () => {
  it('moves to the first point and draws lines to the rest', () => {
    expect(
      linePath([
        { x: 0, y: 10 },
        { x: 5.123, y: 2 },
      ]),
    ).toBe('M0 10 L5.1 2');
    expect(linePath([])).toBe('');
  });
});

describe('stacking', () => {
  it('accumulates bands', () => {
    expect(
      stackSeries([
        [1, 2],
        [3, 4],
        [0, 1],
      ]),
    ).toEqual([
      [1, 2],
      [4, 6],
      [4, 7],
    ]);
  });

  it('closes an area along the bottom edge in reverse', () => {
    expect(areaPath([0, 10], [20, 20], [5, 8])).toBe('M0 5 L10 8 L10 20 L0 20 Z');
    expect(areaPath([], [], [])).toBe('');
  });
});

describe('visible slices', () => {
  it('keeps samples and events inside the domain and skips the start-up event', () => {
    const samples = [sample(1), sample(60), sample(130)];
    expect(visibleSamples(samples, [0, 120]).map((s) => s.t)).toEqual([1, 60]);
    const events = [
      { t: 0, kind: 'info' as const, text: 'path', at: null },
      { t: 30, kind: 'chaos' as const, text: 'kill', at: null },
      { t: 500, kind: 'chaos' as const, text: 'later', at: null },
    ];
    expect(visibleEvents(events, [0, 120]).map((e) => e.text)).toEqual(['kill']);
  });
});

describe('chart data', () => {
  it('lists only the error kinds that happened, after ok', () => {
    const data = requestsData([
      sample(1),
      sample(2, { ok: 5, errors: { '500': 0, '502': 5, '503': 0, '504': 0, unreachable: 0 } }),
    ]);
    expect(data.series.map((s) => s.key)).toEqual(['ok', '502']);
    expect(data.stacked).toBe(true);
    expect(yMax(data)).toBe(10);
  });

  it('draws latency percentiles', () => {
    const data = latencyData([sample(1, { p50: 20, p95: 300 })]);
    expect(data.series.map((s) => s.key)).toEqual(['p50', 'p95']);
    expect(yMax(data)).toBe(500);
  });

  it('draws one CPU line per service with its name', () => {
    const service = (nodeId: string, cpuPercent: number) => ({
      nodeId,
      rps: 1,
      cpuPercent,
      instances: 1,
      healthy: 1,
      queue: 0,
    });
    const data = cpuData(
      [
        sample(1, { services: [service('a', 10)] }),
        sample(2, { services: [service('a', 50), service('b', 5)] }),
      ],
      (id) => id.toUpperCase(),
    );
    expect(data.series.map((s) => s.label)).toEqual(['A', 'B']);
    expect(data.series[1]?.values).toEqual([0, 5]);
  });

  it('pairs connections with a dashed limit', () => {
    const db = { nodeId: 'p', connections: 80, maxConnections: 100, queryMs: 5 };
    const data = connectionsData([sample(1, { databases: [db] })], () => 'postgres');
    expect(data.series.map((s) => [s.label, s.dashed ?? false])).toEqual([
      ['postgres', false],
      ['postgres max', true],
    ]);
    expect(yMax(data)).toBe(100);
  });
});

describe('tickLabel', () => {
  it('shortens long latencies to seconds and large counts to thousands', () => {
    expect(tickLabel(30000, 'ms')).toBe('30s');
    expect(tickLabel(250, 'ms')).toBe('250');
    expect(tickLabel(2500, 'req/s')).toBe('2.5k');
    expect(tickLabel(12.34, '%')).toBe('12.3');
  });
});

describe('rollingMedian', () => {
  it('takes the median of the trailing three values', () => {
    expect(rollingMedian([10, 100, 10, 100, 10])).toEqual([10, 55, 10, 100, 10]);
  });

  it('smooths latency series but not the input samples', () => {
    const samples = [10, 90, 10, 90].map((p95, i) => sample(i, { p95 }));
    const p95 = latencyData(samples).series.find((s) => s.key === 'p95');
    expect(p95?.values).toEqual([10, 50, 10, 90]);
    expect(samples[1]?.p95).toBe(90);
  });
});
