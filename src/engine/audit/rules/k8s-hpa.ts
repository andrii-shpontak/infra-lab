import { clusterOf } from '../../graph/kubernetes';
import { K8S_DOCS } from '../../net/docs';
import type { AuditFinding, AuditRule } from '../types';

export const k8sHpaNoRequests: AuditRule = {
  id: 'k8s-hpa-no-requests',
  severity: 'warning',
  title: 'Autoscaling without a CPU request',
  rationale:
    'A HorizontalPodAutoscaler measures CPU as a share of resources.requests.cpu. A container without a request has nothing to divide by, so the autoscaler cannot compute a utilisation.',
  docsUrl: K8S_DOCS.hpa,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const node of graph.nodes) {
      if (node.kind !== 'app' || node.autoscaling === null || clusterOf(graph, node) === null) {
        continue;
      }
      if (node.resources.cpu > 0) continue;
      findings.push({
        ruleId: 'k8s-hpa-no-requests',
        severity: 'warning',
        message: `${node.name} has autoscaling but no CPU request, so the HPA cannot compute its utilisation.`,
        fix: `Set a CPU amount in the resources of ${node.name}: it becomes resources.requests.cpu.`,
        docsUrl: K8S_DOCS.hpa,
        at: [{ type: 'service', id: node.id }],
        trace: null,
      });
    }
    return findings;
  },
};

export const k8sHpaNoMetrics: AuditRule = {
  id: 'k8s-hpa-no-metrics',
  severity: 'warning',
  title: 'Autoscaling on a cluster without metrics-server',
  rationale:
    'The HPA reads CPU usage from the metrics API, which metrics-server provides. Without it the autoscaler reports unknown metrics and never changes the replica count.',
  docsUrl: K8S_DOCS.metricsServer,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const node of graph.nodes) {
      if (node.kind !== 'app' || node.autoscaling === null) continue;
      const cluster = clusterOf(graph, node);
      if (cluster === null || cluster.kubernetes.metricsServer) continue;
      findings.push({
        ruleId: 'k8s-hpa-no-metrics',
        severity: 'warning',
        message: `${node.name} has autoscaling, but ${cluster.name} runs no metrics-server: the HPA never scales.`,
        fix: `Turn on Metrics server in the settings of ${cluster.name}.`,
        docsUrl: K8S_DOCS.metricsServer,
        at: [
          { type: 'service', id: node.id },
          { type: 'host', id: cluster.id },
        ],
        trace: null,
      });
    }
    return findings;
  },
};
