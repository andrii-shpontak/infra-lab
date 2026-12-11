import { deriveEdges } from '../../graph/edges';
import { connectionRequest } from '../../reachability/suggest';
import { trace } from '../../reachability/trace';
import type { AuditFinding, AuditRule } from '../types';

const DNS_DOCS = 'https://docs.docker.com/engine/network/#dns-services';

export const unreachableDependency: AuditRule = {
  id: 'unreachable-dependency',
  severity: 'error',
  title: 'Dependency that can not be reached',
  rationale:
    'A service points at another one (a variable or a proxy route), but a trace from it never gets there, so the app fails at runtime.',
  docsUrl: DNS_DOCS,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    const seen = new Set<string>();
    for (const edge of deriveEdges(graph)) {
      const source = graph.nodes.find((n) => n.id === edge.sourceId);
      const target = graph.nodes.find((n) => n.id === edge.targetId);
      const pair = `${edge.sourceId}->${edge.targetId}`;
      if (source?.placement == null || target === undefined || seen.has(pair)) continue;
      if (edge.kind === 'route' && target.placement === null) continue;
      const request = connectionRequest(graph, edge);
      if (request === null) continue;
      const result = trace(graph, request);
      const failed = result.hops.at(-1);
      if (result.outcome.kind !== 'blocked' || failed === undefined) continue;
      seen.add(pair);
      findings.push({
        ruleId: 'unreachable-dependency',
        severity: 'error',
        message: `${source.name} can't reach ${target.name}: ${failed.title}.`,
        fix: failed.fix ?? failed.detail,
        docsUrl: failed.docsUrl ?? DNS_DOCS,
        at: [
          ...(failed.at === null ? [] : [failed.at]),
          { type: 'service', id: source.id },
          { type: 'service', id: target.id },
        ],
        trace: request,
      });
    }
    return findings;
  },
};
