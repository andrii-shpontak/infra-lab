import type { TimelineEvent } from '../../engine';
import {
  areaPath,
  linePath,
  linearScale,
  stackSeries,
  tickLabel,
  visibleEvents,
  xDomain,
  yMax,
  type ChartData,
} from './charts';

const WIDTH = 360;
const HEIGHT = 112;
const MARGIN = { left: 34, right: 6, top: 6, bottom: 16 };

const EVENT_COLOR: Record<TimelineEvent['kind'], string> = {
  chaos: '#f87171',
  deploy: '#60a5fa',
  scale: '#34d399',
  health: '#fbbf24',
  info: '#9ca3af',
};

export const eventColor = (kind: TimelineEvent['kind']): string => EVENT_COLOR[kind];

export function Chart({
  title,
  unit,
  data,
  events,
}: {
  title: string;
  unit: string;
  data: ChartData;
  events: readonly TimelineEvent[];
}) {
  const latest = data.times[data.times.length - 1] ?? 0;
  const domain = xDomain(latest);
  const top = yMax(data);
  const x = linearScale(domain[0], domain[1], MARGIN.left, WIDTH - MARGIN.right);
  const y = linearScale(0, top, HEIGHT - MARGIN.bottom, MARGIN.top);
  const xs = data.times.map(x);
  const baseline = HEIGHT - MARGIN.bottom;
  const tops = data.stacked ? stackSeries(data.series.map((s) => s.values)) : [];

  return (
    <figure className="min-w-0 space-y-1">
      <figcaption className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
        <span className="font-medium text-white/80">{title}</span>
        {data.series.map((s) => (
          <span key={s.key} className="flex items-center gap-1 text-[11px] text-white/55">
            <span
              className="inline-block h-1.5 w-3 rounded-sm"
              style={{ backgroundColor: s.color }}
            />
            {s.label}
          </span>
        ))}
      </figcaption>
      <svg
        role="img"
        aria-label={title}
        viewBox={`0 0 ${String(WIDTH)} ${String(HEIGHT)}`}
        className="w-full rounded-md border border-white/10 bg-[#0b0b12]"
      >
        {[0, top / 2, top].map((tick) => (
          <g key={tick}>
            <line
              x1={MARGIN.left}
              x2={WIDTH - MARGIN.right}
              y1={y(tick)}
              y2={y(tick)}
              stroke="#ffffff14"
            />
            <text
              x={MARGIN.left - 4}
              y={y(tick) + 3}
              textAnchor="end"
              fontSize={9}
              fill="#ffffff80"
            >
              {tickLabel(tick, unit)}
            </text>
          </g>
        ))}
        <text x={MARGIN.left} y={HEIGHT - 3} fontSize={9} fill="#ffffff60">
          {String(Math.round(domain[0]))}s
        </text>
        <text
          x={WIDTH - MARGIN.right}
          y={HEIGHT - 3}
          textAnchor="end"
          fontSize={9}
          fill="#ffffff60"
        >
          {String(Math.round(domain[1]))}s · {unit}
        </text>
        {data.stacked
          ? data.series.map((s, index) => {
              const upper = (tops[index] ?? []).map(y);
              const lower = index === 0 ? xs.map(() => baseline) : (tops[index - 1] ?? []).map(y);
              return (
                <path
                  key={s.key}
                  d={areaPath(xs, lower, upper)}
                  fill={s.color}
                  fillOpacity={0.75}
                />
              );
            })
          : data.series.map((s) => (
              <path
                key={s.key}
                d={linePath(s.values.map((value, i) => ({ x: xs[i] ?? 0, y: y(value) })))}
                fill="none"
                stroke={s.color}
                strokeWidth={1.5}
                strokeDasharray={s.dashed ? '4 3' : undefined}
              />
            ))}
        {visibleEvents(events, domain).map((event, index) => (
          <line
            key={`${String(event.t)}:${String(index)}`}
            x1={x(event.t)}
            x2={x(event.t)}
            y1={MARGIN.top}
            y2={baseline}
            stroke={EVENT_COLOR[event.kind]}
            strokeWidth={1}
            strokeDasharray="2 2"
          >
            <title>{`${String(Math.round(event.t))}s: ${event.text}`}</title>
          </line>
        ))}
      </svg>
    </figure>
  );
}
