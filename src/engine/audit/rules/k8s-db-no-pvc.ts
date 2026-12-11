import { clusterOf } from '../../graph/kubernetes';
import { K8S_DOCS } from '../../net/docs';
import type { AuditFinding, AuditRule } from '../types';

export const k8sDbNoPvc: AuditRule = {
  id: 'k8s-db-no-pvc',
  severity: 'warning',
  title: 'Database in a cluster without a volume',
  rationale:
    "A pod's own filesystem disappears with the pod, and pods are recreated all the time (rollouts, node failures). Only a PersistentVolumeClaim keeps the data.",
  docsUrl: K8S_DOCS.persistentVolumes,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const node of graph.nodes) {
      if (node.kind !== 'database' || node.volume !== null) continue;
      const cluster = clusterOf(graph, node);
      if (cluster === null) continue;
      findings.push({
        ruleId: 'k8s-db-no-pvc',
        severity: 'warning',
        message: `${node.name} runs in ${cluster.name} without a volume: its data is gone when the pod is recreated.`,
        fix: `Add a volume to ${node.name} in its Deploy tab: it becomes a PersistentVolumeClaim.`,
        docsUrl: K8S_DOCS.persistentVolumes,
        at: [{ type: 'service', id: node.id }],
        trace: null,
      });
    }
    return findings;
  },
};
