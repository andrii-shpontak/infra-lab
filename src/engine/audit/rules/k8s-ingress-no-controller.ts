import { clusterOf } from '../../graph/kubernetes';
import { K8S_DOCS } from '../../net/docs';
import type { AuditFinding, AuditRule } from '../types';

export const k8sIngressNoController: AuditRule = {
  id: 'k8s-ingress-no-controller',
  severity: 'error',
  title: 'Ingress without an ingress controller',
  rationale:
    'An Ingress is only rules stored in the API. A controller (ingress-nginx, Traefik) has to read them and listen on 80 and 443; without one the Ingress does nothing.',
  docsUrl: K8S_DOCS.ingressController,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const node of graph.nodes) {
      if (node.kind !== 'proxy' || node.engine !== 'ingress') continue;
      const cluster = clusterOf(graph, node);
      if (cluster === null || cluster.kubernetes.ingressController !== null) continue;
      findings.push({
        ruleId: 'k8s-ingress-no-controller',
        severity: 'error',
        message: `${node.name} is an Ingress, but ${cluster.name} has no ingress controller: nothing serves its rules.`,
        fix: `Set Ingress controller in the settings of ${cluster.name} (ingress-nginx or Traefik).`,
        docsUrl: K8S_DOCS.ingressController,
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
