import { describe, expect, it } from 'vitest';
import { database, deploy, findingsOf, first, graphWithHosts, STAGING_ID } from '../../testing';
import type { DatabaseBackup } from '../../model/types';
import { databaseNoBackup } from './database-no-backup';

function findings(backup: DatabaseBackup | null, environmentId?: string) {
  const { graph, hosts } = graphWithHosts('hetzner');
  const db = database('postgres', 'postgres', environmentId);
  db.volume = { sizeGb: 5 };
  db.backup = backup;
  deploy(graph, db, first(hosts));
  return findingsOf(databaseNoBackup, graph);
}

describe('database-no-backup', () => {
  it('flags a production database with a volume and no backup', () => {
    const [finding] = findings(null);
    expect(finding).toMatchObject({ ruleId: 'database-no-backup', severity: 'warning' });
    expect(finding?.message).toContain('no backup');
    expect(finding?.fix).toContain('object storage');
  });

  it('flags a backup that dies with the server, saying why', () => {
    const named = findings({ schedule: 'daily', destination: 'named-volume', retentionDays: 7 });
    expect(named[0]?.message).toContain('docker compose down -v');
    const directory = findings({
      schedule: 'daily',
      destination: 'host-directory',
      retentionDays: 7,
    });
    expect(directory[0]?.message).toContain('own server');
  });

  it('is quiet for object storage, for staging and for a database without a volume', () => {
    expect(
      findings({ schedule: 'daily', destination: 'object-storage', retentionDays: 7 }),
    ).toEqual([]);
    expect(findings(null, STAGING_ID)).toEqual([]);
    const { graph, hosts } = graphWithHosts('hetzner');
    const db = database('postgres');
    db.volume = null;
    deploy(graph, db, first(hosts));
    expect(findingsOf(databaseNoBackup, graph)).toEqual([]);
  });
});
