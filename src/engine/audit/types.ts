import type { EnvironmentId, InfraGraph } from '../model/types';
import type { ReachabilityMatrix, TraceLocation, TraceRequest } from '../reachability/types';

export type AuditSeverity = 'error' | 'warning' | 'tip';

export interface AuditFinding {
  ruleId: string;
  severity: AuditSeverity;
  /** What is wrong, naming the concrete service/server/record. */
  message: string;
  fix: string;
  docsUrl: string;
  /** First entry is what "Show" selects. */
  at: TraceLocation[];
  /** A trace that demonstrates the problem, when there is one. */
  trace: TraceRequest | null;
}

/**
 * What `runAudit` returns: the environment of the first service in `at`, or
 * `null` when the finding is about shared infrastructure (servers, DNS).
 */
export interface ScopedFinding extends AuditFinding {
  environmentId: EnvironmentId | null;
}

/** Shared, precomputed data so rules don't each rerun the expensive parts. */
export interface AuditContext {
  graph: InfraGraph;
  matrix: ReachabilityMatrix;
}

export interface AuditRule {
  id: string;
  severity: AuditSeverity;
  /** Short name for the rule list: `Database reachable from the internet`. */
  title: string;
  /** Why the rule exists, shown when the user expands it. */
  rationale: string;
  docsUrl: string;
  check(context: AuditContext): AuditFinding[];
}
