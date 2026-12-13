import { nodeLabel } from '../../environments/helpers';
import { acmeProblem } from '../../reachability/acme';
import type { AuditFinding, AuditRule } from '../types';

const ACME_DOCS = 'https://letsencrypt.org/docs/challenge-types/';

export const acmeCannotValidate: AuditRule = {
  id: 'acme-cannot-validate',
  severity: 'error',
  title: "Certificate that Let's Encrypt can't issue",
  rationale:
    "A proxy with automatic TLS gets its certificate only if Let's Encrypt can validate the name: it connects from the internet to port 80 (HTTP-01) or, with Caddy, 443 (TLS-ALPN-01). Without a working DNS record, an open port, and an answer from this proxy, the site has no certificate at all.",
  docsUrl: ACME_DOCS,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const proxy of graph.nodes) {
      if (proxy.kind !== 'proxy' || proxy.tls !== 'auto' || proxy.placement === null) continue;
      const seen = new Set<string>();
      for (const route of proxy.routes) {
        if (route.host === '' || route.host.includes('*') || seen.has(route.host)) continue;
        seen.add(route.host);
        const problem = acmeProblem(graph, proxy, route.host);
        if (problem === null) continue;
        findings.push({
          ruleId: 'acme-cannot-validate',
          severity: 'error',
          message: `${nodeLabel(graph, proxy)} can't get a certificate for ${route.host}: ${problem.error}`,
          fix: problem.fix,
          docsUrl: problem.docsUrl,
          at: [{ type: 'service', id: proxy.id }],
          trace: { source: { kind: 'internet' }, target: `https://${route.host}` },
        });
      }
    }
    return findings;
  },
};
