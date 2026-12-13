import { useMemo } from 'react';
import {
  reachabilityMatrix,
  runAudit,
  trace,
  type EnvironmentId,
  type ScopedFinding,
  type InfraGraph,
  type ReachabilityMatrix,
  type TraceRequest,
  type TraceResult,
} from '../engine';
import { useActiveEnvironment, useLab } from '../store';
import { failureKey, isDiagnosed, isRevealed } from './missions/diagnosis';
import { neutralHighlight, pathHighlight, type PathHighlight } from './tracePath';

// immer gives a new graph reference only when something changed, so one entry
// per reference means each change is analysed once for every component.
const matrices = new WeakMap<InfraGraph, Map<EnvironmentId, ReachabilityMatrix>>();
const audits = new WeakMap<InfraGraph, Map<string, ScopedFinding[]>>();
const traces = new WeakMap<TraceRequest, { graph: InfraGraph; result: TraceResult }>();

function matrixOf(graph: InfraGraph, environmentId: EnvironmentId): ReachabilityMatrix {
  let byEnvironment = matrices.get(graph);
  if (byEnvironment === undefined) {
    byEnvironment = new Map();
    matrices.set(graph, byEnvironment);
  }
  let matrix = byEnvironment.get(environmentId);
  if (matrix === undefined) {
    matrix = reachabilityMatrix(graph, environmentId);
    byEnvironment.set(environmentId, matrix);
  }
  return matrix;
}

function auditOf(graph: InfraGraph, disabled: readonly string[]): ScopedFinding[] {
  const key = [...disabled].sort().join(',');
  let byRules = audits.get(graph);
  if (byRules === undefined) {
    byRules = new Map();
    audits.set(graph, byRules);
  }
  let findings = byRules.get(key);
  if (findings === undefined) {
    findings = runAudit(graph, new Set(disabled));
    byRules.set(key, findings);
  }
  return findings;
}

export function traceOf(graph: InfraGraph, request: TraceRequest): TraceResult {
  const cached = traces.get(request);
  if (cached?.graph === graph) return cached.result;
  const result = trace(graph, request);
  traces.set(request, { graph, result });
  return result;
}

export function useMatrix(): ReachabilityMatrix | null {
  const graph = useLab((s) => s.project?.graph);
  const environment = useActiveEnvironment();
  return graph && environment ? matrixOf(graph, environment.id) : null;
}

const NO_FINDINGS: ScopedFinding[] = [];

export function useAudit(): ScopedFinding[] {
  const graph = useLab((s) => s.project?.graph);
  const disabled = useLab((s) => s.auditDisabled);
  return graph ? auditOf(graph, disabled) : NO_FINDINGS;
}

export function useTraceResult(): TraceResult | null {
  const graph = useLab((s) => s.project?.graph);
  const request = useLab((s) => s.trace);
  return graph && request ? traceOf(graph, request) : null;
}

export interface DiagnosisGate {
  /** Diagnose first is on for the open mission or incident. */
  active: boolean;
  /** Failure key of the current blocked trace. */
  key: string | null;
  /** A blocked trace whose failure the user has not located yet; its answer stays hidden. */
  undiagnosed: boolean;
  revealed: boolean;
}

export function useDiagnosisGate(): DiagnosisGate {
  const result = useTraceResult();
  const active = useLab((s) => s.missionId !== null && s.diagnosis.enabled);
  const diagnosis = useLab((s) => s.diagnosis);
  const key = result ? failureKey(result) : null;
  return {
    active,
    key,
    undiagnosed: active && key !== null && !isDiagnosed(diagnosis, key),
    revealed: active && key !== null && isRevealed(diagnosis, key),
  };
}

/** Topology draws the Internet node, so its path starts there for internet and laptop sources. */
export function usePathHighlight(withInternet: boolean): PathHighlight | null {
  const result = useTraceResult();
  const { undiagnosed } = useDiagnosisGate();
  return useMemo(() => {
    const highlight = result ? pathHighlight(result, withInternet) : null;
    return highlight && undiagnosed ? neutralHighlight(highlight) : highlight;
  }, [result, withInternet, undiagnosed]);
}
