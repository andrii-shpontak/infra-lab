import { clusterOf } from '../../graph/kubernetes';
import type { AuditFinding, AuditRule } from '../types';

const VOLUME_DOCS = 'https://docs.docker.com/engine/storage/volumes/';

export const databaseNoVolume: AuditRule = {
  id: 'database-no-volume',
  severity: 'warning',
  title: 'Database without a volume',
  rationale: 'Data written inside a container is lost when the container is recreated.',
  docsUrl: VOLUME_DOCS,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const node of graph.nodes) {
      // A database in a cluster is reported by k8s-db-no-pvc.
      if (node.kind !== 'database' || node.volume !== null || clusterOf(graph, node) !== null)
        continue;
      findings.push({
        ruleId: 'database-no-volume',
        severity: 'warning',
        message: `${node.name} has no volume: its data is gone when the container is recreated.`,
        fix: `Add a volume to ${node.name} in its Deploy tab.`,
        docsUrl: VOLUME_DOCS,
        at: [{ type: 'service', id: node.id }],
        trace: null,
      });
    }
    return findings;
  },
};
