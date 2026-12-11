import { HOST_PROVIDERS } from '../../providers';
import type { AuditFinding, AuditRule } from '../types';

const UFW_DOCS = 'https://help.ubuntu.com/community/UFW';
const DOCS = {
  aws: 'https://docs.aws.amazon.com/vpc/latest/userguide/vpc-security-groups.html',
  hetzner: 'https://docs.hetzner.com/cloud/firewalls/overview/',
  digitalocean: 'https://docs.digitalocean.com/products/networking/firewalls/',
  home: UFW_DOCS,
} as const;

export const noFirewall: AuditRule = {
  id: 'no-firewall',
  severity: 'warning',
  title: 'Public server without any firewall',
  rationale:
    'With no cloud firewall and no ufw, every port a process opens is open to the internet.',
  docsUrl: UFW_DOCS,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const host of graph.hosts) {
      // A cluster's public IP belongs to its load balancer, which forwards only declared ports.
      if (host.kind === 'kubernetes-cluster') continue;
      const provider = HOST_PROVIDERS[host.provider];
      const cloudOff = provider.cloudFirewall === 'none' || !host.cloudFirewall.enabled;
      if (host.publicIp === null || !cloudOff || host.hostFirewall.enabled) continue;
      findings.push({
        ruleId: 'no-firewall',
        severity: 'warning',
        message: `${host.name} has a public IP and no firewall at all.`,
        fix:
          provider.cloudFirewallLabel === null
            ? `Enable ufw on ${host.name} and allow only the ports you need.`
            : `Enable the ${provider.cloudFirewallLabel} on ${host.name} and allow only the ports you need, or turn on ufw.`,
        docsUrl: DOCS[host.provider],
        at: [{ type: 'host', id: host.id }],
        trace: null,
      });
    }
    return findings;
  },
};
