import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import {
  createSimulation,
  stepSimulation,
  type EnvironmentId,
  type HostId,
  type InfraGraph,
  type NodeId,
  type SecondSample,
  type SimCommand,
  type Simulation,
  type TimelineEvent,
  type TrafficPattern,
} from '../../engine';
import { liveStatsOf, type LiveStats } from './liveStats';
import { shouldNotify, simMsForFrame, type Speed } from './runner';

const SEED = 7;

export interface SimForm {
  /** Empty until the user picks one; the panel then falls back to the first suggestion. */
  entry: string;
  rps: number;
  pattern: TrafficPattern;
}

/** What a simulation is built from, captured when it starts. */
export interface SimContext {
  graph: InfraGraph;
  environmentId: EnvironmentId;
  entry: string;
}

export interface ClusterNodeRef {
  hostId: HostId;
  nodeIndex: number;
}

const sameNode = (a: ClusterNodeRef, b: ClusterNodeRef): boolean =>
  a.hostId === b.hostId && a.nodeIndex === b.nodeIndex;

interface SimUiState {
  form: SimForm;
  /** Mutable engine state: it lives here, outside immer, and `revision` tells React it moved. */
  sim: Simulation | null;
  /** The graph the simulation was built from, to notice edits made afterwards. */
  graph: InfraGraph | null;
  running: boolean;
  speed: Speed;
  /** Copies of the engine's growing arrays, so React sees a new reference when they change. */
  samples: readonly SecondSample[];
  events: readonly TimelineEvent[];
  /** Latest per-service numbers for the canvas, rebuilt with every revision. */
  stats: LiveStats | null;
  downHosts: readonly HostId[];
  downNodes: readonly ClusterNodeRef[];
  slowedDatabases: readonly NodeId[];
  /** Deploy section; an empty id means the first deployed app. */
  deployTarget: string;
  brokenRelease: boolean;

  setForm(patch: Partial<SimForm>): void;
  setSpeed(speed: Speed): void;
  setDeployTarget(nodeId: string): void;
  setBrokenRelease(broken: boolean): void;
  play(context: SimContext): void;
  pause(): void;
  reset(): void;
  command(context: SimContext, command: SimCommand): void;
  /** Restores every killed server and every slowed database. */
  restore(): void;
  frame(deltaMs: number, now: number): void;
}

let notified = { samples: 0, events: 0, at: 0 };

export const simStore = createStore<SimUiState>()((set, get) => {
  const publish = (now: number): void => {
    const { sim, downHosts } = get();
    notified = {
      samples: sim?.samples.length ?? 0,
      events: sim?.events.length ?? 0,
      at: now,
    };
    set({
      samples: sim ? sim.samples.slice() : [],
      events: sim ? sim.events.slice() : [],
      stats: sim ? liveStatsOf(sim, downHosts) : null,
    });
  };

  const ensure = (context: SimContext): Simulation => {
    const existing = get().sim;
    if (existing) return existing;
    const { form } = get();
    const sim = createSimulation(context.graph, {
      environmentId: context.environmentId,
      entry: context.entry,
      rps: form.rps,
      pattern: form.pattern,
      seed: SEED,
    });
    set({ sim, graph: context.graph, downHosts: [], downNodes: [], slowedDatabases: [] });
    return sim;
  };

  const apply = (sim: Simulation, command: SimCommand): void => {
    stepSimulation(sim, 0, [command]);
    if (command.kind === 'kill-host') {
      set((state) => ({ downHosts: [...new Set([...state.downHosts, command.hostId])] }));
    } else if (command.kind === 'restore-host') {
      set((state) => ({ downHosts: state.downHosts.filter((id) => id !== command.hostId) }));
    } else if (command.kind === 'kill-node') {
      const ref = { hostId: command.hostId, nodeIndex: command.nodeIndex };
      set((state) => ({
        downNodes: state.downNodes.some((n) => sameNode(n, ref))
          ? state.downNodes
          : [...state.downNodes, ref],
      }));
    } else if (command.kind === 'restore-node') {
      const ref = { hostId: command.hostId, nodeIndex: command.nodeIndex };
      set((state) => ({ downNodes: state.downNodes.filter((n) => !sameNode(n, ref)) }));
    } else if (command.kind === 'slow-database') {
      set((state) => ({
        slowedDatabases:
          command.factor === 1
            ? state.slowedDatabases.filter((id) => id !== command.nodeId)
            : [...new Set([...state.slowedDatabases, command.nodeId])],
      }));
    }
  };

  return {
    form: { entry: '', rps: 100, pattern: 'steady' },
    sim: null,
    graph: null,
    running: false,
    speed: 1,
    samples: [],
    events: [],
    stats: null,
    downHosts: [],
    downNodes: [],
    slowedDatabases: [],
    deployTarget: '',
    brokenRelease: false,

    setForm(patch) {
      const { sim } = get();
      set((state) => ({ form: { ...state.form, ...patch } }));
      if (sim && patch.rps !== undefined) {
        apply(sim, { kind: 'set-rps', rps: patch.rps });
        publish(performance.now());
      }
    },
    setSpeed(speed) {
      set({ speed });
    },
    setDeployTarget(nodeId) {
      set({ deployTarget: nodeId });
    },
    setBrokenRelease(broken) {
      set({ brokenRelease: broken });
    },
    play(context) {
      ensure(context);
      set({ running: true });
      publish(performance.now());
    },
    pause() {
      set({ running: false });
      publish(performance.now());
    },
    reset() {
      notified = { samples: 0, events: 0, at: 0 };
      set({
        sim: null,
        graph: null,
        running: false,
        downHosts: [],
        downNodes: [],
        slowedDatabases: [],
        samples: [],
        events: [],
        stats: null,
      });
    },
    command(context, command) {
      const sim = ensure(context);
      apply(sim, command);
      set({ running: true });
      publish(performance.now());
    },
    restore() {
      const { sim, downHosts, downNodes, slowedDatabases } = get();
      if (!sim) return;
      for (const hostId of downHosts) apply(sim, { kind: 'restore-host', hostId });
      for (const ref of downNodes) apply(sim, { kind: 'restore-node', ...ref });
      for (const nodeId of slowedDatabases) {
        apply(sim, { kind: 'slow-database', nodeId, factor: 1 });
      }
      publish(performance.now());
    },
    frame(deltaMs, now) {
      const { sim, speed } = get();
      if (!sim) return;
      stepSimulation(sim, simMsForFrame(deltaMs, speed));
      if (
        shouldNotify({
          samples: sim.samples.length,
          events: sim.events.length,
          notifiedSamples: notified.samples,
          notifiedEvents: notified.events,
          now,
          lastAt: notified.at,
        })
      ) {
        publish(now);
      }
    },
  };
});

export function useSim<T>(selector: (state: SimUiState) => T): T {
  return useStore(simStore, selector);
}
