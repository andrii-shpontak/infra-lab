import type { AuditFinding, AuditRule } from '../types';
import { PROXY_HEALTH_DOCS } from './helpers';

export const activeWithoutHealthcheck: AuditRule = {
  id: 'active-without-healthcheck',
  severity: 'warning',
  title: 'Active health checks against a service without a healthcheck path',
  rationale:
    'Active health checks probe a path on every upstream. A service with no healthcheck has no path to probe, so the proxy has nothing to ask.',
  docsUrl: PROXY_HEALTH_DOCS.caddy,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const proxy of graph.nodes) {
      if (proxy.kind !== 'proxy' || proxy.loadBalancing.healthChecks !== 'active') continue;
      const seen = new Set<string>();
      for (const route of proxy.routes) {
        const target = graph.nodes.find((node) => node.id === route.targetId);
        if (target?.kind !== 'app' || target.healthcheck !== null || seen.has(target.id)) continue;
        seen.add(target.id);
        findings.push({
          ruleId: 'active-without-healthcheck',
          severity: 'warning',
          message: `${proxy.name} runs active health checks, but ${target.name} has no healthcheck path to probe.`,
          fix: `Add a healthcheck path to ${target.name} in its Deploy tab, or switch ${proxy.name} to passive health checks.`,
          docsUrl: PROXY_HEALTH_DOCS[proxy.engine],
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
