import { nodeLabel } from '../../environments/helpers';
import { trace } from '../../reachability/trace';
import { variableTargets } from '../../reachability/suggest';
import type { AuditFinding, AuditRule } from '../types';

const DOCKER_NETWORKS_DOCS = 'https://docs.docker.com/engine/network/';

export const crossEnvironmentConnection: AuditRule = {
  id: 'cross-environment-connection',
  severity: 'error',
  title: 'Connection into another environment',
  rationale:
    'A variable of one environment holds an address that a trace follows into a service of a different environment, typically because a copied environment still points at the original database or API. Staging then reads and writes production data.',
  docsUrl: DOCKER_NETWORKS_DOCS,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const source of graph.nodes) {
      for (const { key, target } of variableTargets(graph, source)) {
        const request = { source: { kind: 'service', nodeId: source.id }, target } as const;
        const { outcome } = trace(graph, request);
        if (outcome.kind !== 'reached' || outcome.target.type !== 'service') continue;
        const reachedId = outcome.target.id;
        const reached = graph.nodes.find((node) => node.id === reachedId);
        if (reached === undefined || reached.environmentId === source.environmentId) continue;
        findings.push({
          ruleId: 'cross-environment-connection',
          severity: 'error',
          message: `${nodeLabel(graph, source)} reaches ${nodeLabel(graph, reached)} through ${key}.`,
          fix: `Point ${key} at a ${graph.environments.find((e) => e.id === source.environmentId)?.name ?? 'same-environment'} service, e.g. \${{postgres.DATABASE_URL}}.`,
          docsUrl: DOCKER_NETWORKS_DOCS,
          at: [
            { type: 'service', id: source.id },
            { type: 'service', id: reached.id },
          ],
          trace: request,
        });
      }
    }
    return findings;
  },
};
