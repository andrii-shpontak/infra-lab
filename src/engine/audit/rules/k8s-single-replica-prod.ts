import { clusterOf } from '../../graph/kubernetes';
import { K8S_DOCS } from '../../net/docs';
import type { AuditFinding, AuditRule } from '../types';

export const k8sSingleReplicaProd: AuditRule = {
  id: 'k8s-single-replica-prod',
  severity: 'tip',
  title: 'Production Deployment with one replica',
  rationale:
    'With one replica every rollout and every node failure is downtime: the only pod has to stop before its replacement can serve.',
  docsUrl: K8S_DOCS.deployment,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const node of graph.nodes) {
      if (node.kind !== 'app' || node.replicas !== 1) continue;
      if ((node.autoscaling?.min ?? 1) > 1) continue;
      const cluster = clusterOf(graph, node);
      const tier = graph.environments.find(
        (environment) => environment.id === node.environmentId,
      )?.tier;
      if (cluster === null || tier !== 'production') continue;
      findings.push({
        ruleId: 'k8s-single-replica-prod',
        severity: 'tip',
        message: `${node.name} runs one replica in production on ${cluster.name}: every rollout or node failure takes it down.`,
        fix: `Raise Replicas of ${node.name} to 2 or more.`,
        docsUrl: K8S_DOCS.deployment,
        at: [{ type: 'service', id: node.id }],
        trace: null,
      });
    }
    return findings;
  },
};
