import { AWS_DOCS } from '../../net/docs';
import type { AuditFinding, AuditRule } from '../types';

export const rdsPublic: AuditRule = {
  id: 'rds-public',
  severity: 'error',
  title: 'RDS database marked publicly accessible',
  rationale:
    'With Publicly accessible on, the endpoint of an RDS instance resolves to a public address outside the VPC. Only its security group then stands between the database and every password-guessing bot on the internet.',
  docsUrl: AWS_DOCS.rdsAccess,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const host of graph.hosts) {
      if (host.kind !== 'managed-database' || !host.publiclyAccessible) continue;
      findings.push({
        ruleId: 'rds-public',
        severity: 'error',
        message: `${host.name} is publicly accessible: its endpoint ${host.endpoint ?? ''} resolves to a public address outside the VPC.`,
        fix: `Turn Publicly accessible off and put ${host.name} in private subnets. Let the apps in the VPC connect, and use a bastion host or a VPN for your own access.`,
        docsUrl: AWS_DOCS.rdsAccess,
        at: [{ type: 'host', id: host.id }],
        trace: null,
      });
    }
    return findings;
  },
};
