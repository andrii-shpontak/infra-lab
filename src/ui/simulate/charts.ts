import type {
  DatabaseSample,
  ErrorKind,
  SecondSample,
  ServiceSample,
  TimelineEvent,
} from '../../engine';

export interface Point {
  x: number;
  y: number;
}

export interface Series {
  key: string;
  label: string;
  color: string;
  values: number[];
  dashed?: boolean;
}

export interface ChartData {
  /** Simulated seconds, one per value of every series. */
  times: number[];
  series: Series[];
  stacked: boolean;
  /** Smallest top of the y axis, so an idle chart does not zoom into noise. */
  minMax: number;
}

export const WINDOW_SEC = 120;

const round = (value: number): string => String(Math.round(value * 10) / 10);

/** Smallest 1, 2 or 5 times a power of ten that is not below `value`. */
export function niceMax(value: number, minimum: number): number {
  const target = Math.max(value, minimum);
  if (!(target > 0)) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(target));
  for (const step of [1, 2, 5, 10]) {
    if (step * magnitude >= target - 1e-9) return step * magnitude;
  }
  return 10 * magnitude;
}

export function linearScale(
  d0: number,
  d1: number,
  r0: number,
  r1: number,
): (value: number) => number {
  if (d1 === d0) return () => r0;
  return (value) => r0 + ((value - d0) / (d1 - d0)) * (r1 - r0);
}

/** The visible time range: it fills up to the window, then scrolls. */
export function xDomain(latest: number, span: number = WINDOW_SEC): [number, number] {
  const start = Math.max(0, latest - span);
  return [start, start + span];
}

export function linePath(points: readonly Point[]): string {
  return points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${round(point.x)} ${round(point.y)}`)
    .join(' ');
}

/** Running totals: entry `i` is the top edge of band `i` once every band below it is added. */
export function stackSeries(series: readonly (readonly number[])[]): number[][] {
  const length = series.reduce((max, values) => Math.max(max, values.length), 0);
  const totals: number[] = Array.from({ length }, () => 0);
  return series.map((values) =>
    totals.map((total, index) => {
      const next = total + (values[index] ?? 0);
      totals[index] = next;
      return next;
    }),
  );
}

export function areaPath(
  xs: readonly number[],
  bottoms: readonly number[],
  tops: readonly number[],
): string {
  if (xs.length === 0) return '';
  const upper = xs.map((x, i) => `${i === 0 ? 'M' : 'L'}${round(x)} ${round(tops[i] ?? 0)}`);
  const lower = xs.map((x, i) => `L${round(x)} ${round(bottoms[i] ?? 0)}`).reverse();
  return `${upper.join(' ')} ${lower.join(' ')} Z`;
}

export function visibleSamples(
  samples: readonly SecondSample[],
  domain: readonly [number, number],
): SecondSample[] {
  return samples.filter((sample) => sample.t >= domain[0] && sample.t <= domain[1]);
}

export function visibleEvents(
  events: readonly TimelineEvent[],
  domain: readonly [number, number],
): TimelineEvent[] {
  return events.filter((event) => event.t > 0 && event.t >= domain[0] && event.t <= domain[1]);
}

export const ERROR_COLORS: Record<ErrorKind, string> = {
  '500': '#f87171',
  '502': '#fb923c',
  '503': '#fbbf24',
  '504': '#e879f9',
  unreachable: '#9ca3af',
};

const ERROR_KINDS: ErrorKind[] = ['500', '502', '503', '504', 'unreachable'];

export function requestsData(samples: readonly SecondSample[]): ChartData {
  const used = ERROR_KINDS.filter((kind) => samples.some((sample) => sample.errors[kind] > 0));
  return {
    times: samples.map((s) => s.t),
    stacked: true,
    minMax: 10,
    series: [
      { key: 'ok', label: 'ok', color: '#34d399', values: samples.map((s) => s.ok) },
      ...used.map((kind) => ({
        key: kind,
        label: kind,
        color: ERROR_COLORS[kind],
        values: samples.map((s) => s.errors[kind]),
      })),
    ],
  };
}

/** Median of the trailing `window` values (fewer at the start); tames the per-second sawtooth of percentiles. */
export function rollingMedian(values: readonly number[], window = 3): number[] {
  return values.map((_, index) => {
    const slice = values.slice(Math.max(0, index - window + 1), index + 1).sort((a, b) => a - b);
    const mid = slice.length >> 1;
    return slice.length % 2 === 1
      ? (slice[mid] ?? 0)
      : ((slice[mid - 1] ?? 0) + (slice[mid] ?? 0)) / 2;
  });
}

export function latencyData(samples: readonly SecondSample[]): ChartData {
  return {
    times: samples.map((s) => s.t),
    stacked: false,
    minMax: 50,
    series: [
      {
        key: 'p50',
        label: 'p50',
        color: '#60a5fa',
        values: rollingMedian(samples.map((s) => s.p50)),
      },
      {
        key: 'p95',
        label: 'p95',
        color: '#f59e0b',
        values: rollingMedian(samples.map((s) => s.p95)),
      },
    ],
  };
}

export const PALETTE = ['#a78bfa', '#34d399', '#60a5fa', '#f59e0b', '#f472b6', '#2dd4bf'];

function idsOf(
  samples: readonly SecondSample[],
  pick: (sample: SecondSample) => readonly { nodeId: string }[],
): string[] {
  return [...new Set(samples.flatMap((sample) => pick(sample).map((entry) => entry.nodeId)))];
}

export function cpuData(
  samples: readonly SecondSample[],
  nameOf: (nodeId: string) => string,
): ChartData {
  const valueOf = (sample: SecondSample, id: string): ServiceSample | undefined =>
    sample.services.find((s) => s.nodeId === id);
  return {
    times: samples.map((s) => s.t),
    stacked: false,
    minMax: 100,
    series: idsOf(samples, (s) => s.services).map((id, index) => ({
      key: id,
      label: nameOf(id),
      color: PALETTE[index % PALETTE.length] ?? '#a78bfa',
      values: samples.map((s) => valueOf(s, id)?.cpuPercent ?? 0),
    })),
  };
}

export function connectionsData(
  samples: readonly SecondSample[],
  nameOf: (nodeId: string) => string,
): ChartData {
  const valueOf = (sample: SecondSample, id: string): DatabaseSample | undefined =>
    sample.databases.find((d) => d.nodeId === id);
  return {
    times: samples.map((s) => s.t),
    stacked: false,
    minMax: 10,
    series: idsOf(samples, (s) => s.databases).flatMap((id, index) => {
      const color = PALETTE[index % PALETTE.length] ?? '#a78bfa';
      return [
        {
          key: id,
          label: nameOf(id),
          color,
          values: samples.map((s) => valueOf(s, id)?.connections ?? 0),
        },
        {
          key: `${id}:max`,
          label: `${nameOf(id)} max`,
          color,
          dashed: true,
          values: samples.map((s) => valueOf(s, id)?.maxConnections ?? 0),
        },
      ];
    }),
  };
}

/** Top of the y axis: the tallest stack or line, rounded up to a readable number. */
export function yMax(data: ChartData): number {
  const tops = data.stacked
    ? (stackSeries(data.series.map((s) => s.values)).at(-1) ?? [])
    : data.series.flatMap((s) => s.values);
  return niceMax(
    tops.reduce((max, value) => Math.max(max, value), 0),
    data.minMax,
  );
}

/** Axis labels get ~30 px, so large values are shortened: 30000 ms → `30s`, 2500 req/s → `2.5k`. */
export function tickLabel(value: number, unit: string): string {
  const round = (n: number): string => String(Math.round(n * 10) / 10);
  if (unit === 'ms' && value >= 1000) return `${round(value / 1000)}s`;
  if (value >= 1000) return `${round(value / 1000)}k`;
  return round(value);
}
