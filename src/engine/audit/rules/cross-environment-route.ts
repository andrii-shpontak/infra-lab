import { nodeLabel } from '../../environments/helpers';
import type { AuditFinding, AuditRule } from '../types';

const PROXY_DOCS = 'https://caddyserver.com/docs/caddyfile/directives/reverse_proxy';

export const crossEnvironmentRoute: AuditRule = {
  id: 'cross-environment-route',
  severity: 'warning',
  title: 'Proxy route into another environment',
  rationale:
    'A proxy forwards traffic to a service that belongs to a different environment. Both environments now depend on that one proxy, so restarting or misconfiguring it takes both down.',
  docsUrl: PROXY_DOCS,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const proxy of graph.nodes) {
      if (proxy.kind !== 'proxy') continue;
      for (const route of proxy.routes) {
        const target = graph.nodes.find((node) => node.id === route.targetId);
        if (target === undefined || target.environmentId === proxy.environmentId) continue;
        findings.push({
          ruleId: 'cross-environment-route',
          severity: 'warning',
          message: `${nodeLabel(graph, proxy)} routes ${route.host === '' ? '*' : route.host}${route.pathPrefix} to ${nodeLabel(graph, target)}.`,
          fix: "Give staging its own proxy, or accept that both environments now depend on one proxy's config and restarts.",
          docsUrl: PROXY_DOCS,
          at: [
            { type: 'service', id: proxy.id },
            { type: 'service', id: target.id },
          ],
          trace: null,
        });
      }
    }
    return findings;
  },
};
