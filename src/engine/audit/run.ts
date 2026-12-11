import type { InfraGraph } from '../model/types';
import { reachabilityMatrix } from '../reachability/matrix';
import { AUDIT_RULES } from './rules';
import type { AuditSeverity, ScopedFinding } from './types';

const SEVERITY_ORDER: Record<AuditSeverity, number> = { error: 0, warning: 1, tip: 2 };

/** The matrix is computed once and shared by every rule; `Array.sort` is stable, so rule order breaks ties. */
export function runAudit(graph: InfraGraph, disabled: ReadonlySet<string>): ScopedFinding[] {
  const context = { graph, matrix: reachabilityMatrix(graph) };
  const environmentOfService = (id: string): string | undefined =>
    graph.nodes.find((node) => node.id === id)?.environmentId;
  return AUDIT_RULES.filter((rule) => !disabled.has(rule.id))
    .flatMap((rule) => rule.check(context))
    .map((finding): ScopedFinding => {
      const service = finding.at.find((location) => location.type === 'service');
      const environmentId = service === undefined ? undefined : environmentOfService(service.id);
      return { ...finding, environmentId: environmentId ?? null };
    })
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}
