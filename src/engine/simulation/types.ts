import type { EnvironmentId, HostId, NodeId } from '../model/types';
import type { TraceLocation } from '../reachability/types';

export type TrafficPattern = 'steady' | 'ramp' | 'spike';

export interface SimulationConfig {
  environmentId: EnvironmentId;
  /** Target URL requested from the internet, e.g. `https://api.example.com/`. */
  entry: string;
  rps: number;
  pattern: TrafficPattern;
  seed: number;
}

export type SimCommand =
  | { kind: 'kill-host'; hostId: HostId }
  | { kind: 'restore-host'; hostId: HostId }
  | { kind: 'kill-node'; hostId: HostId; nodeIndex: number }
  | { kind: 'restore-node'; hostId: HostId; nodeIndex: number }
  | { kind: 'kill-instance'; nodeId: NodeId }
  | { kind: 'slow-database'; nodeId: NodeId; factor: number }
  | { kind: 'set-rps'; rps: number }
  | { kind: 'deploy'; nodeId: NodeId; broken: boolean };

/** `unreachable`: the trace itself is blocked, so no request ever gets in. */
export type ErrorKind = '500' | '502' | '503' | '504' | 'unreachable';

export interface ServiceSample {
  nodeId: NodeId;
  rps: number;
  cpuPercent: number;
  instances: number;
  healthy: number;
  queue: number;
}

export interface DatabaseSample {
  nodeId: NodeId;
  connections: number;
  maxConnections: number;
  queryMs: number;
}

/** Aggregated over one simulated second ending at `t`. */
export interface SecondSample {
  t: number;
  offered: number;
  ok: number;
  errors: Record<ErrorKind, number>;
  p50: number;
  p95: number;
  services: ServiceSample[];
  databases: DatabaseSample[];
}

export interface TimelineEvent {
  /** Simulated seconds since the start. */
  t: number;
  kind: 'chaos' | 'deploy' | 'scale' | 'health' | 'info';
  text: string;
  at: TraceLocation | null;
}

export interface Simulation {
  readonly config: SimulationConfig;
  /** Simulated milliseconds since the start. */
  t: number;
  samples: SecondSample[];
  events: TimelineEvent[];
  /** Human-readable request path from the trace: `internet → caddy → api ×3 → postgres`. */
  path: string[];
  /** Title of the hop that blocks the entry trace; `null` when requests get through. */
  blockedBy: string | null;
}

export interface Scenario {
  config: SimulationConfig;
  durationSec: number;
  commands: { atSec: number; command: SimCommand }[];
}

export interface WindowSummary {
  errorRate: number;
  p95: number;
  ok: number;
}

export interface ScenarioResult {
  samples: SecondSample[];
  events: TimelineEvent[];
  /** Aggregates samples with `fromSec <= t < toSec`. */
  window(fromSec: number, toSec: number): WindowSummary;
}
