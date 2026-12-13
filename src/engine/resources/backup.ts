import type { DatabaseNode, InfraGraph } from '../model/types';

export const COMPOSE_DOWN_DOCS = 'https://docs.docker.com/reference/cli/docker/compose/down/';
export const DUMP_DOCS = 'https://www.postgresql.org/docs/current/backup-dump.html';

export interface BackupScenario {
  id: 'compose-down-v' | 'server-lost' | 'drop-table';
  label: string;
  survives: boolean;
  explanation: string;
  docsUrl: string;
}

export interface BackupDrill {
  scenarios: BackupScenario[];
  /** `null` without a backup: nothing is ever saved. */
  maxDataLossHours: number | null;
}

/** What each destination outlives; the dump is only as safe as the place it is written to. */
export function backupDrill(_graph: InfraGraph, db: DatabaseNode): BackupDrill {
  const backup = db.backup;
  const destination = backup?.destination;
  const noBackup = 'There is no backup, so there is nothing to restore from.';
  return {
    maxDataLossHours: backup === null ? null : backup.schedule === 'hourly' ? 1 : 24,
    scenarios: [
      {
        id: 'compose-down-v',
        label: 'docker compose down -v',
        survives: destination === 'host-directory' || destination === 'object-storage',
        explanation:
          backup === null
            ? noBackup
            : destination === 'named-volume'
              ? '-v deletes the named volumes of the project, and the backups live in one of them, next to the database they protect.'
              : destination === 'host-directory'
                ? 'The dumps are in a directory on the server, which -v does not touch.'
                : 'A copy of every dump is uploaded to object storage, outside Docker. The uploader only copies, so the emptied local volume deletes nothing there.',
        docsUrl: COMPOSE_DOWN_DOCS,
      },
      {
        id: 'server-lost',
        label: 'The server is lost',
        survives: destination === 'object-storage',
        explanation:
          backup === null
            ? noBackup
            : destination === 'object-storage'
              ? 'The dumps are in a bucket that does not depend on this server.'
              : 'The dumps sit on the same disk as the database, so a dead server takes both. Send them off the machine (3-2-1: three copies, two media, one off-site).',
        docsUrl: DUMP_DOCS,
      },
      {
        id: 'drop-table',
        label: 'DROP TABLE by mistake',
        survives: backup !== null,
        explanation:
          backup === null
            ? noBackup
            : 'A dump taken before the mistake restores the table, at the cost of what was written after it.',
        docsUrl: DUMP_DOCS,
      },
    ],
  };
}
