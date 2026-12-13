import { clusterOf } from '../../graph/kubernetes';
import { CERT_MANAGER_DOCS } from '../../net/docs';
import type { AuditFinding, AuditRule } from '../types';

export const k8sNoCertManager: AuditRule = {
  id: 'k8s-no-cert-manager',
  severity: 'error',
  title: 'Ingress asks for a certificate, but the cluster has no cert-manager',
  rationale:
    "An Ingress only names a TLS secret; something must request the certificate from Let's Encrypt and store it there. That is cert-manager. Without it the secret never appears and the ingress controller serves its self-signed default certificate.",
  docsUrl: CERT_MANAGER_DOCS.install,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const node of graph.nodes) {
      if (node.kind !== 'proxy' || node.engine !== 'ingress' || node.tls !== 'auto') continue;
      const cluster = clusterOf(graph, node);
      if (cluster === null || cluster.kubernetes.certManager) continue;
      findings.push({
        ruleId: 'k8s-no-cert-manager',
        severity: 'error',
        message: `${node.name} wants an automatic certificate, but ${cluster.name} has no cert-manager: the secret ${node.name}-tls never appears and visitors get the controller's self-signed certificate.`,
        fix: `Install cert-manager in ${cluster.name} and create a ClusterIssuer named letsencrypt (turn on cert-manager in the cluster settings).`,
        docsUrl: CERT_MANAGER_DOCS.install,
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
