import { HOST_PROVIDERS } from '../../providers';
import { trace } from '../../reachability/trace';
import type { TraceRequest } from '../../reachability/types';
import type { AuditFinding, AuditRule } from '../types';

const SSHD_DOCS = 'https://man.openbsd.org/sshd_config';

export const sshOpenToWorld: AuditRule = {
  id: 'ssh-open-to-world',
  severity: 'warning',
  title: 'SSH open to the whole internet',
  rationale:
    'Port 22 on a public address is probed constantly. Limit it to your own address or a VPN, and allow key-based login only.',
  docsUrl: SSHD_DOCS,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const host of graph.hosts) {
      if (host.publicIp === null) continue;
      const request: TraceRequest = {
        source: { kind: 'internet' },
        target: `ssh root@${host.publicIp}`,
      };
      const { outcome } = trace(graph, request);
      if (outcome.kind !== 'reached') continue;
      const layer = HOST_PROVIDERS[host.provider].cloudFirewallLabel ?? 'firewall';
      findings.push({
        ruleId: 'ssh-open-to-world',
        severity: 'warning',
        message: `SSH on ${host.name} is open to the whole internet.`,
        fix: `Allow 22/tcp only from your own IP (or through a VPN) in ${host.name}'s ${layer}, and allow key-based login only (PasswordAuthentication no).`,
        docsUrl: SSHD_DOCS,
        at: [{ type: 'host', id: host.id }],
        trace: request,
      });
    }
    return findings;
  },
};
