import type { AuditFinding, AuditRule } from '../types';
import { PROXY_HEALTH_DOCS, routePools } from './helpers';

export const noHealthChecksInPool: AuditRule = {
  id: 'no-health-checks-in-pool',
  severity: 'warning',
  title: 'Several upstreams behind a proxy without health checks',
  rationale:
    "Docker's own healthcheck only labels a container unhealthy; it does not take it out of the balancing. Without passive or active health checks on the proxy, a dead replica keeps getting its share of requests.",
  docsUrl: PROXY_HEALTH_DOCS.caddy,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const proxy of graph.nodes) {
      if (proxy.kind !== 'proxy' || proxy.loadBalancing.healthChecks !== 'none') continue;
      const engine = proxy.engine;
      for (const pool of routePools(graph, proxy)) {
        const replicated = pool.filter((member) => member.kind === 'app' && member.replicas > 1);
        const [only] = pool;
        let message: string;
        if (pool.length >= 2) {
          message = `${engine} keeps sending requests to a dead member of the pool ${pool.map((m) => m.name).join(', ')}: it has no health checks.`;
        } else if (only !== undefined && replicated.length > 0) {
          message = `${engine} keeps sending requests to a dead ${only.name} replica: it has no health checks.`;
        } else {
          continue;
        }
        findings.push({
          ruleId: 'no-health-checks-in-pool',
          severity: 'warning',
          message,
          fix: `Set Health checks to passive (or active, with a healthcheck path on the service) in ${proxy.name}'s Networking tab.`,
          docsUrl: PROXY_HEALTH_DOCS[proxy.engine],
          at: [
            { type: 'service', id: proxy.id },
            ...pool.map((member) => ({ type: 'service' as const, id: member.id })),
          ],
          trace: null,
        });
      }
    }
    return findings;
  },
};
