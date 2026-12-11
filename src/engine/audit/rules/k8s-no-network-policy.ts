import { clusterOf, isCluster } from '../../graph/kubernetes';
import { K8S_DOCS } from '../../net/docs';
import type { AuditFinding, AuditRule } from '../types';

export const k8sNoNetworkPolicy: AuditRule = {
  id: 'k8s-no-network-policy',
  severity: 'tip',
  title: 'Namespace without a default-deny NetworkPolicy',
  rationale:
    'Kubernetes isolates nothing by default: every pod reaches every pod, in every namespace. A policy that selects all pods and allows nothing turns that around, and further policies open only what is needed.',
  docsUrl: K8S_DOCS.networkPolicy,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const cluster of graph.hosts.filter(isCluster)) {
      for (const environment of graph.environments) {
        const pods = graph.nodes.filter(
          (node) =>
            node.environmentId === environment.id &&
            clusterOf(graph, node)?.id === cluster.id &&
            !(node.kind === 'proxy' && node.engine === 'ingress'),
        );
        const [first] = pods;
        if (first === undefined) continue;
        const hasDefaultDeny = graph.networkPolicies.some(
          (policy) => policy.environmentId === environment.id && policy.serviceName === null,
        );
        if (hasDefaultDeny) continue;
        findings.push({
          ruleId: 'k8s-no-network-policy',
          severity: 'tip',
          message: `Namespace ${environment.name} on ${cluster.name} has no default-deny NetworkPolicy: every pod can reach every other pod.`,
          fix: `Add a default-deny policy to ${environment.name}, then allow each connection that is needed (for example api to postgres).`,
          docsUrl: K8S_DOCS.networkPolicy,
          at: [
            { type: 'service', id: first.id },
            { type: 'host', id: cluster.id },
          ],
          trace: null,
        });
      }
    }
    return findings;
  },
};
