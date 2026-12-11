import { fqdnOf } from '../../graph/derived';
import type { AuditFinding, AuditRule } from '../types';

const DNS_DOCS = 'https://developers.cloudflare.com/dns/manage-dns-records/';

export const staleDnsRecord: AuditRule = {
  id: 'stale-dns-record',
  severity: 'warning',
  title: 'DNS record pointing at nothing',
  rationale:
    "A records hold a literal IP. When a server is replaced its IP changes and the record keeps pointing at the old address, or at someone else's machine.",
  docsUrl: DNS_DOCS,
  check({ graph }) {
    const owned = new Set(
      graph.hosts.flatMap((host) => [
        ...(host.publicIp === null ? [] : [host.publicIp]),
        ...host.interfaces.map((iface) => iface.ip),
      ]),
    );
    const findings: AuditFinding[] = [];
    for (const zone of graph.dnsZones) {
      for (const record of zone.records) {
        if (record.type !== 'A' || owned.has(record.value)) continue;
        findings.push({
          ruleId: 'stale-dns-record',
          severity: 'warning',
          message: `${fqdnOf(zone, record)} points at ${record.value}, which no server in this project has.`,
          fix: "Update the record to the server's current public IP, or delete it.",
          docsUrl: DNS_DOCS,
          at: [{ type: 'dnsZone', id: zone.id }],
          trace: null,
        });
      }
    }
    return findings;
  },
};
