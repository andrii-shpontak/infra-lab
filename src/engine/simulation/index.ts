import type { InfraGraph } from '../model/types';
import { advance, applyCommand } from './step';
import { buildState, type SimState } from './state';
import type {
  ErrorKind,
  Scenario,
  ScenarioResult,
  SecondSample,
  SimCommand,
  Simulation,
  SimulationConfig,
  WindowSummary,
} from './types';

const states = new WeakMap<Simulation, SimState>();

function stateOf(sim: Simulation): SimState {
  const state = states.get(sim);
  if (state === undefined) throw new Error('This simulation was not created by createSimulation.');
  return state;
}

export function createSimulation(graph: InfraGraph, config: SimulationConfig): Simulation {
  const state = buildState(graph, config);
  states.set(state.sim, state);
  return state.sim;
}

/** Commands apply at the current time, before the clock moves. */
export function stepSimulation(sim: Simulation, ms: number, commands: SimCommand[] = []): void {
  const state = stateOf(sim);
  for (const command of commands) applyCommand(state, command);
  advance(state, ms);
}

const ERROR_KINDS: ErrorKind[] = ['500', '502', '503', '504', 'unreachable'];

function summarize(samples: SecondSample[], fromSec: number, toSec: number): WindowSummary {
  const inside = samples.filter((sample) => sample.t >= fromSec && sample.t < toSec);
  const offered = inside.reduce((sum, s) => sum + s.offered, 0);
  const ok = inside.reduce((sum, s) => sum + s.ok, 0);
  const failed = inside.reduce(
    (sum, s) => sum + ERROR_KINDS.reduce((inner, kind) => inner + s.errors[kind], 0),
    0,
  );
  const withLatency = inside.filter((s) => s.ok > 0).sort((a, b) => a.p95 - b.p95);
  const weight = withLatency.reduce((sum, s) => sum + s.ok, 0);
  let p95 = 0;
  let cumulative = 0;
  for (const sample of withLatency) {
    cumulative += sample.ok;
    p95 = sample.p95;
    if (cumulative >= 0.95 * weight) break;
  }
  return { errorRate: offered === 0 ? 0 : failed / offered, p95, ok };
}

export function runScenario(graph: InfraGraph, scenario: Scenario): ScenarioResult {
  const sim = createSimulation(graph, scenario.config);
  const commands = [...scenario.commands].sort((a, b) => a.atSec - b.atSec);
  for (let second = 0; second < scenario.durationSec; second += 1) {
    stepSimulation(
      sim,
      1000,
      commands.filter((entry) => entry.atSec === second).map((entry) => entry.command),
    );
  }
  return {
    samples: sim.samples,
    events: sim.events,
    window: (fromSec, toSec) => summarize(sim.samples, fromSec, toSec),
  };
}
