import { clusterOf, isCluster } from '../../graph/kubernetes';
import { K8S_DOCS } from '../../net/docs';
import type { AuditFinding, AuditRule } from '../types';

export const k8sPolicyIgnored: AuditRule = {
  id: 'k8s-policy-ignored',
  severity: 'warning',
  title: 'NetworkPolicy on a CNI that ignores it',
  rationale:
    'The API server accepts NetworkPolicy objects whatever the network plugin is. Flannel does not enforce them, so the policies look active and do nothing.',
  docsUrl: K8S_DOCS.networkPlugins,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const cluster of graph.hosts.filter(isCluster)) {
      if (cluster.kubernetes.cni !== 'flannel') continue;
      const pods = graph.nodes.filter((node) => clusterOf(graph, node)?.id === cluster.id);
      const policies = graph.networkPolicies.filter((policy) =>
        pods.some((pod) => pod.environmentId === policy.environmentId),
      );
      if (policies.length === 0) continue;
      findings.push({
        ruleId: 'k8s-policy-ignored',
        severity: 'warning',
        message: `${cluster.name} uses flannel, which ignores NetworkPolicy: its ${String(policies.length)} polic${policies.length === 1 ? 'y has' : 'ies have'} no effect.`,
        fix: `Change the CNI of ${cluster.name} to Calico or Cilium.`,
        docsUrl: K8S_DOCS.networkPlugins,
        at: [{ type: 'host', id: cluster.id }],
        trace: null,
      });
    }
    return findings;
  },
};
