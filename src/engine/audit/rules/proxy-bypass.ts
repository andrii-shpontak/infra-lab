import type { AuditFinding, AuditRule } from '../types';
import { endpointOf, internetCells, PUBLISH_DOCS } from './helpers';

export const proxyBypass: AuditRule = {
  id: 'proxy-bypass',
  severity: 'warning',
  title: 'Service reachable around its proxy',
  rationale:
    "A service behind a reverse proxy should only be reachable through it. A direct published port skips the proxy's TLS and any access rules.",
  docsUrl: PUBLISH_DOCS,
  check(context) {
    const findings: AuditFinding[] = [];
    for (const { node, cell } of internetCells(context)) {
      if (cell.access !== 'public') continue;
      const proxy = context.graph.nodes.find(
        (p) => p.kind === 'proxy' && p.routes.some((route) => route.targetId === node.id),
      );
      if (proxy === undefined) continue;
      findings.push({
        ruleId: 'proxy-bypass',
        severity: 'warning',
        message: `${node.name} is behind ${proxy.name}, but ${endpointOf(cell.request?.target)} also exposes it directly, skipping TLS and whatever ${proxy.name} enforces.`,
        fix: `Remove the publication in ${node.name}'s Deploy tab, or publish it on 127.0.0.1 so only ${proxy.name} can reach it.`,
        docsUrl: PUBLISH_DOCS,
        at: [
          { type: 'service', id: node.id },
          { type: 'service', id: proxy.id },
        ],
        trace: cell.request,
      });
    }
    return findings;
  },
};
