import { fqdnOf } from '../../graph/derived';
import { CLOUDFLARE_DOCS } from '../../net/docs';
import type { AuditFinding, AuditRule } from '../types';

export const cloudflareFlexible: AuditRule = {
  id: 'cloudflare-flexible',
  severity: 'warning',
  title: 'Cloudflare talks to the origin over plain HTTP',
  rationale:
    'In Flexible mode only the visitor-to-Cloudflare leg is encrypted. Cloudflare then connects to your server over HTTP on port 80, so anyone on that path can read the traffic, including cookies and logins.',
  docsUrl: CLOUDFLARE_DOCS.flexible,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const zone of graph.dnsZones) {
      if (zone.cloudflare?.sslMode !== 'flexible') continue;
      for (const record of zone.records) {
        // A tunnel carries its own encryption; the SSL/TLS mode does not apply to it.
        if (!record.proxied || record.value.endsWith('.cfargotunnel.com')) continue;
        findings.push({
          ruleId: 'cloudflare-flexible',
          severity: 'warning',
          message: `${fqdnOf(zone, record)} is proxied in a zone set to Flexible: traffic from Cloudflare to the origin travels in clear text.`,
          fix: `Give the origin a certificate (a free Cloudflare Origin CA one is enough) and switch ${zone.domain} to Full (strict).`,
          docsUrl: CLOUDFLARE_DOCS.strict,
          at: [{ type: 'dnsZone', id: zone.id }],
          trace: null,
        });
      }
    }
    return findings;
  },
};
