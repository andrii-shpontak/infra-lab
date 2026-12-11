import { fqdnOf, hostByPublicIp } from '../../graph/derived';
import { CLOUDFLARE_DOCS } from '../../net/docs';
import { trace } from '../../reachability/trace';
import type { TraceRequest } from '../../reachability/types';
import type { AuditFinding, AuditRule } from '../types';

/** A request that got past the firewalls and the listener, even if the proxy then found no route for a bare IP. */
function answered(graph: Parameters<typeof trace>[0], request: TraceRequest): boolean {
  const result = trace(graph, request);
  if (result.outcome.kind === 'reached') return true;
  const failed = result.hops.find((hop) => hop.status === 'fail');
  return failed?.layer === 'proxy' || failed?.layer === 'container';
}

export const cloudflareOriginOpen: AuditRule = {
  id: 'cloudflare-origin-open',
  severity: 'warning',
  title: 'Cloudflare can be bypassed',
  rationale:
    'A proxied name hides the origin, but if the server still answers on its own address anyone who learns that address can skip the WAF, the cache and the DDoS protection by connecting directly.',
  docsUrl: CLOUDFLARE_DOCS.originCa,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const zone of graph.dnsZones) {
      for (const record of zone.records) {
        if (!record.proxied || record.type !== 'A') continue;
        const host = hostByPublicIp(graph, record.value);
        if (host === null) continue;
        const open = (['https', 'http'] as const)
          .map((scheme): TraceRequest => ({
            source: { kind: 'internet' },
            target: `${scheme}://${record.value}/`,
          }))
          .find((request) => answered(graph, request));
        if (open === undefined) continue;
        findings.push({
          ruleId: 'cloudflare-origin-open',
          severity: 'warning',
          message: `${fqdnOf(zone, record)} is proxied by Cloudflare, but ${host.name} still answers on ${open.target} for anyone: the WAF and the cache can be skipped.`,
          fix: `In ${host.name}'s firewall allow ports 80 and 443 only from Cloudflare's ranges (Allow Cloudflare IPs…), or serve the site through a Cloudflare Tunnel and close the ports.`,
          docsUrl: CLOUDFLARE_DOCS.tunnelFirewall,
          at: [
            { type: 'dnsZone', id: zone.id },
            { type: 'host', id: host.id },
          ],
          trace: open,
        });
      }
    }
    return findings;
  },
};
