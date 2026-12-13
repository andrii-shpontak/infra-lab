import { Pause, Play, RotateCcw } from 'lucide-react';
import { useMemo } from 'react';
import {
  isCluster,
  kubernetesAddresses,
  suggestTargets,
  type AppNode,
  type DatabaseNode,
  type InfraGraph,
  type SimCommand,
  type TrafficPattern,
} from '../../engine';
import { labStore, useActiveEnvironment, useLab } from '../../store';
import { inputClass } from '../fields';
import { HelpTip } from '../HelpTip';
import { showLocation } from '../navigation';
import { Chart, eventColor } from './Chart';
import {
  connectionsData,
  cpuData,
  latencyData,
  requestsData,
  visibleSamples,
  xDomain,
} from './charts';
import { MAX_RPS, MIN_RPS, rpsFromSlider, SLIDER_STEPS, sliderFromRps, SPEEDS } from './runner';
import { simStore, useSim, type SimContext } from './simStore';

const PATTERNS: readonly { value: TrafficPattern; label: string }[] = [
  { value: 'steady', label: 'Steady' },
  { value: 'ramp', label: 'Ramp up' },
  { value: 'spike', label: 'Spike' },
];

const withSlash = (target: string): string =>
  /^https?:\/\/[^/]+$/.test(target) ? `${target}/` : target;

function entryOptions(graph: InfraGraph): string[] {
  return suggestTargets(graph, { kind: 'internet' })
    .map((suggestion) => withSlash(suggestion.target))
    .filter((target) => /^https?:\/\//.test(target));
}

function placedApps(graph: InfraGraph, environmentId: string): AppNode[] {
  return graph.nodes.filter(
    (n): n is AppNode =>
      n.kind === 'app' && n.environmentId === environmentId && n.placement !== null,
  );
}

function placedDatabases(graph: InfraGraph, environmentId: string): DatabaseNode[] {
  return graph.nodes.filter(
    (n): n is DatabaseNode =>
      n.kind === 'database' && n.environmentId === environmentId && n.placement !== null,
  );
}

function ActionSelect({
  label,
  options,
  onPick,
  className = inputClass,
}: {
  label: string;
  className?: string;
  options: readonly { value: string; label: string }[];
  onPick: (value: string) => void;
}) {
  return (
    <select
      aria-label={label}
      className={className}
      value=""
      disabled={options.length === 0}
      onChange={(event) => {
        if (event.target.value !== '') onPick(event.target.value);
      }}
    >
      <option value="">{label}</option>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

const sectionTitle = 'text-xs font-semibold uppercase tracking-wide text-white/50';
const buttonClass =
  'rounded-md border border-white/10 px-2.5 py-1.5 text-sm text-white/80 hover:bg-white/5 disabled:opacity-40';

export function SimulatePanel() {
  const graph = useLab((s) => s.project?.graph);
  const environment = useActiveEnvironment();
  const form = useSim((s) => s.form);
  const sim = useSim((s) => s.sim);
  const simGraph = useSim((s) => s.graph);
  const running = useSim((s) => s.running);
  const speed = useSim((s) => s.speed);
  const downHosts = useSim((s) => s.downHosts);
  const downNodes = useSim((s) => s.downNodes);
  const slowed = useSim((s) => s.slowedDatabases);
  const samples = useSim((s) => s.samples);
  const events = useSim((s) => s.events);
  const deployId = useSim((s) => s.deployTarget);
  const broken = useSim((s) => s.brokenRelease);

  const entries = useMemo(() => (graph ? entryOptions(graph) : []), [graph]);
  if (!graph || !environment) return null;

  const entry = entries.includes(form.entry) ? form.entry : (entries[0] ?? '');
  const context: SimContext = { graph, environmentId: environment.id, entry };
  const apps = placedApps(graph, environment.id);
  const databases = placedDatabases(graph, environment.id);
  const usedHosts = graph.hosts.filter((host) =>
    graph.nodes.some((n) => n.environmentId === environment.id && n.placement?.hostId === host.id),
  );
  const clusterNodes = kubernetesAddresses(graph).nodes;
  const killableNodes = graph.hosts.filter(isCluster).flatMap((host) =>
    (clusterNodes.get(host.id) ?? []).map((node) => ({
      value: `${host.id}:${String(node.index)}`,
      label: `${host.name} · node ${String(node.index + 1)} (${node.name})`,
    })),
  );
  const deployNode = apps.find((a) => a.id === deployId) ?? apps[0];
  const nameOf = (id: string): string => graph.nodes.find((n) => n.id === id)?.name ?? id;
  const run = (command: SimCommand): void => {
    simStore.getState().command(context, command);
  };
  const changed = sim !== null && simGraph !== graph;
  const canStart = entry !== '';

  const latest = samples[samples.length - 1]?.t ?? 0;
  const shown = visibleSamples(samples, xDomain(latest));

  const smallSelect = inputClass.replace('w-full', 'w-44');
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 space-y-2 border-b border-white/10 px-3 py-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-white/55">
            Simulate
            <HelpTip topic="simulation" />
          </div>
          <label className="flex items-center gap-1.5">
            <span className="text-xs text-white/55">Entry</span>
            <select
              aria-label="Entry"
              className={`${smallSelect} max-w-56 font-mono text-xs`}
              value={entry}
              disabled={sim !== null}
              onChange={(event) => {
                simStore.getState().setForm({ entry: event.target.value });
              }}
            >
              {entries.length === 0 && <option value="">No public address</option>}
              {entries.map((target) => (
                <option key={target} value={target}>
                  {target}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-white/55">RPS</span>
            <input
              type="range"
              aria-label="RPS slider"
              min={0}
              max={SLIDER_STEPS}
              value={sliderFromRps(form.rps)}
              className="w-32 accent-violet-500"
              onChange={(event) => {
                simStore.getState().setForm({ rps: rpsFromSlider(Number(event.target.value)) });
              }}
            />
            <input
              type="number"
              aria-label="RPS"
              min={MIN_RPS}
              max={MAX_RPS}
              value={form.rps}
              className={`${inputClass} w-20`}
              onChange={(event) => {
                const next = Number(event.target.value);
                if (Number.isFinite(next) && next >= MIN_RPS && next <= MAX_RPS) {
                  simStore.getState().setForm({ rps: Math.round(next) });
                }
              }}
            />
          </div>
          <label className="flex items-center gap-1.5">
            <span className="text-xs text-white/55">Pattern</span>
            <select
              aria-label="Pattern"
              className={smallSelect}
              value={form.pattern}
              disabled={sim !== null}
              onChange={(event) => {
                const next = PATTERNS.find((p) => p.value === event.target.value);
                if (next) simStore.getState().setForm({ pattern: next.value });
              }}
            >
              {PATTERNS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-label={running ? 'Pause' : 'Play'}
              title={running ? 'Pause' : 'Play'}
              disabled={!canStart}
              className="rounded-md bg-violet-600 p-1.5 text-white hover:bg-violet-500 disabled:opacity-40"
              onClick={() => {
                if (running) simStore.getState().pause();
                else {
                  if (sim === null) {
                    labStore.getState().recordJournal({
                      kind: 'simulation',
                      text: `Simulation started at ${String(form.rps)} rps, ${form.pattern}`,
                      ok: true,
                    });
                  }
                  simStore.getState().play(context);
                }
              }}
            >
              {running ? <Pause className="size-4" /> : <Play className="size-4" />}
            </button>
            <button
              type="button"
              aria-label="Reset"
              title="Reset"
              disabled={sim === null}
              className="rounded-md border border-white/10 p-1.5 text-white/80 hover:bg-white/5 disabled:opacity-40"
              onClick={() => {
                simStore.getState().reset();
              }}
            >
              <RotateCcw className="size-4" />
            </button>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-white/55">Speed</span>
            <div className="flex overflow-hidden rounded-md border border-white/10">
              {SPEEDS.map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={speed === value}
                  className={`px-2 py-1 text-xs ${
                    speed === value ? 'bg-white/15 text-white' : 'text-white/55 hover:bg-white/5'
                  }`}
                  onClick={() => {
                    simStore.getState().setSpeed(value);
                  }}
                >
                  {String(value)}×
                </button>
              ))}
            </div>
          </div>
          <p className="font-mono text-[11px] text-white/45">
            {sim ? `${String(Math.floor(sim.t / 1000))}s simulated` : 'Not started'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={sectionTitle}>Chaos</span>
            <ActionSelect
              label="Kill server…"
              className={smallSelect}
              options={usedHosts.map((h) => ({ value: h.id, label: h.name }))}
              onPick={(hostId) => {
                run({ kind: 'kill-host', hostId });
              }}
            />
            {killableNodes.length > 0 && (
              <ActionSelect
                label="Kill node…"
                className={smallSelect}
                options={killableNodes}
                onPick={(value) => {
                  const split = value.lastIndexOf(':');
                  run({
                    kind: 'kill-node',
                    hostId: value.slice(0, split),
                    nodeIndex: Number(value.slice(split + 1)),
                  });
                }}
              />
            )}
            <ActionSelect
              label="Kill instance…"
              className={smallSelect}
              options={apps.map((a) => ({ value: a.id, label: a.name }))}
              onPick={(nodeId) => {
                run({ kind: 'kill-instance', nodeId });
              }}
            />
            <ActionSelect
              label="Slow database ×5"
              className={smallSelect}
              options={databases.map((d) => ({ value: d.id, label: d.name }))}
              onPick={(nodeId) => {
                run({ kind: 'slow-database', nodeId, factor: 5 });
              }}
            />
            <button
              type="button"
              className={buttonClass}
              disabled={downHosts.length === 0 && downNodes.length === 0 && slowed.length === 0}
              onClick={() => {
                simStore.getState().restore();
              }}
            >
              Restore
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={sectionTitle}>Deploy</span>
            <select
              aria-label="Deploy service"
              className={smallSelect}
              value={deployNode?.id ?? ''}
              disabled={apps.length === 0}
              onChange={(event) => {
                simStore.getState().setDeployTarget(event.target.value);
              }}
            >
              {apps.length === 0 && <option value="">No deployed app</option>}
              {apps.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <label className="flex cursor-pointer items-center gap-1.5 text-sm text-white/80">
              <input
                type="checkbox"
                className="size-4 accent-violet-500"
                checked={broken}
                onChange={(event) => {
                  simStore.getState().setBrokenRelease(event.target.checked);
                }}
              />
              Broken release
            </label>
            <button
              type="button"
              className={buttonClass}
              disabled={!deployNode || !canStart}
              onClick={() => {
                if (deployNode) run({ kind: 'deploy', nodeId: deployNode.id, broken });
              }}
            >
              Deploy
            </button>
          </div>
        </div>
      </div>

      {changed && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-sm text-amber-200">
          Graph changed — Reset to apply
          <button
            type="button"
            className="rounded border border-amber-400/40 px-2 py-0.5 text-xs hover:bg-amber-500/20"
            onClick={() => {
              simStore.getState().reset();
            }}
          >
            Reset
          </button>
        </div>
      )}
      {sim?.blockedBy != null && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">
          <span>Requests are blocked at {sim.blockedBy}: every one of them fails.</span>
          <button
            type="button"
            className="rounded border border-red-400/40 px-2 py-0.5 text-xs hover:bg-red-500/20"
            onClick={() => {
              labStore
                .getState()
                .openTrace({ source: { kind: 'internet' }, target: sim.config.entry });
            }}
          >
            Trace
          </button>
        </div>
      )}

      {sim === null ? (
        <p className="p-3 text-sm text-white/50">
          Pick an entry and press play to send traffic through the project. Chaos and deploy actions
          start a simulation by themselves.
        </p>
      ) : (
        <div className="flex min-h-0 flex-1 max-md:flex-col">
          <div className="min-w-0 flex-1 space-y-2 overflow-y-auto p-3">
            <p className="font-mono text-xs text-white/70" aria-label="Request path">
              {sim.path.join(' → ')}
            </p>
            <div className="grid grid-cols-2 gap-3 max-md:grid-cols-1 min-[2200px]:grid-cols-4">
              <Chart title="Requests" unit="req/s" data={requestsData(shown)} events={events} />
              <Chart title="Latency" unit="ms" data={latencyData(shown)} events={events} />
              <Chart title="CPU" unit="%" data={cpuData(shown, nameOf)} events={events} />
              <Chart
                title="DB connections"
                unit="conn"
                data={connectionsData(shown, nameOf)}
                events={events}
              />
            </div>
          </div>
          <ul className="w-80 shrink-0 divide-y divide-white/5 overflow-y-auto border-l border-white/10 max-md:max-h-40 max-md:w-full max-md:border-l-0 max-md:border-t">
            {[...events].reverse().map((event, index) => (
              <li key={`${String(event.t)}:${String(index)}`}>
                <button
                  type="button"
                  disabled={event.at === null}
                  className="flex w-full items-start gap-2 px-3 py-1.5 text-left text-xs enabled:hover:bg-white/[0.03]"
                  onClick={() => {
                    if (event.at) showLocation(event.at);
                  }}
                >
                  <span className="w-10 shrink-0 font-mono text-white/45">
                    {String(Math.round(event.t))}s
                  </span>
                  <span
                    className="mt-1 size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: eventColor(event.kind) }}
                  />
                  <span className="min-w-0 text-white/80">{event.text}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
