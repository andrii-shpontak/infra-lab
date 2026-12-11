import { nodeLabel } from '../../environments/helpers';
import { trace } from '../../reachability/trace';
import type { TraceRequest, TraceResult } from '../../reachability/types';
import type { AuditFinding, AuditRule } from '../types';

const PROXY_DOCS = 'https://caddyserver.com/docs/caddyfile/directives/reverse_proxy';

export const routeNotReachable: AuditRule = {
  id: 'route-not-reachable',
  severity: 'warning',
  title: "Proxy route that traffic doesn't reach",
  rationale:
    'A proxy route only matters if requests for its host actually arrive at that proxy. When DNS points the host elsewhere, or a firewall blocks the way, the route is dead config, or worse, the host serves a different environment than you expect.',
  docsUrl: PROXY_DOCS,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    const fromInternet = (target: string): TraceRequest => ({
      source: { kind: 'internet' },
      target,
    });
    const reachedService = (result: TraceResult): string | null =>
      result.outcome.kind === 'reached' && result.outcome.target.type === 'service'
        ? result.outcome.target.id
        : null;

    for (const proxy of graph.nodes) {
      if (proxy.kind !== 'proxy' || proxy.placement === null) continue;
      for (const route of proxy.routes) {
        if (route.host === '' || route.host.includes('*')) continue;
        const target = graph.nodes.find((node) => node.id === route.targetId);
        if (target === undefined) continue;

        const httpsRequest = fromInternet(`https://${route.host}${route.pathPrefix}`);
        const https = trace(graph, httpsRequest);
        const attempts = [https];
        if (reachedService(https) !== target.id) {
          attempts.push(trace(graph, fromInternet(`http://${route.host}${route.pathPrefix}`)));
        }
        if (attempts.some((attempt) => reachedService(attempt) === target.id)) continue;

        const otherId = attempts.map(reachedService).find((id) => id !== null);
        const other = graph.nodes.find((node) => node.id === otherId);
        const where = `${route.host}${route.pathPrefix === '/' ? '' : route.pathPrefix}`;
        const failedAt = https.hops.at(-1)?.title ?? 'the request is invalid';
        findings.push({
          ruleId: 'route-not-reachable',
          severity: 'warning',
          message:
            other === undefined
              ? `${where} doesn't reach ${nodeLabel(graph, target)}: ${failedAt}.`
              : `${where} leads to ${nodeLabel(graph, other)}, not ${nodeLabel(graph, target)}.`,
          fix: `Point a DNS record for ${route.host} at the server running ${nodeLabel(graph, proxy)}, and check the trace.`,
          docsUrl: PROXY_DOCS,
          at: [
            { type: 'service', id: proxy.id },
            { type: 'service', id: target.id },
          ],
          trace: httpsRequest,
        });
      }
    }
    return findings;
  },
};
