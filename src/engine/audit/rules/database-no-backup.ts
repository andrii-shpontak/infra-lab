import { backupDrill, DUMP_DOCS } from '../../resources/backup';
import type { AuditFinding, AuditRule } from '../types';

export const databaseNoBackup: AuditRule = {
  id: 'database-no-backup',
  severity: 'warning',
  title: 'Production database without a backup that survives the server',
  rationale:
    'A volume protects data from a container restart, not from `docker compose down -v`, a dead disk or a lost server. Only a copy outside the server survives all three.',
  docsUrl: DUMP_DOCS,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const node of graph.nodes) {
      if (node.kind !== 'database' || node.volume === null) continue;
      const tier = graph.environments.find((e) => e.id === node.environmentId)?.tier;
      if (tier !== 'production') continue;
      // RDS takes its own snapshots.
      const host = graph.hosts.find((candidate) => candidate.id === node.placement?.hostId);
      if (host?.kind === 'managed-database') continue;
      const drill = backupDrill(graph, node);
      if (drill.scenarios.every((scenario) => scenario.survives)) continue;
      findings.push({
        ruleId: 'database-no-backup',
        severity: 'warning',
        message:
          node.backup === null
            ? `${node.name} has a volume but no backup: one wrong command or a dead server and its data is gone.`
            : node.backup.destination === 'named-volume'
              ? `${node.name} backs up to a named volume: \`docker compose down -v\` deletes the dumps together with the database, and a lost server takes them too.`
              : `${node.name} backs up to a directory on its own server: a lost server takes the dumps together with the database.`,
        fix: `Turn on Backups for ${node.name} and send them to object storage (Backups in its Deploy tab).`,
        docsUrl: DUMP_DOCS,
        at: [{ type: 'service', id: node.id }],
        trace: null,
      });
    }
    return findings;
  },
};
