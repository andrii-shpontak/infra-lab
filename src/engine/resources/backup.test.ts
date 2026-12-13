import { describe, expect, it } from 'vitest';
import { database, graphWithHosts } from '../testing';
import type { DatabaseBackup } from '../model/types';
import { backupDrill } from './backup';

function drill(backup: DatabaseBackup | null) {
  const { graph } = graphWithHosts('hetzner');
  const db = database('postgres');
  db.backup = backup;
  const result = backupDrill(graph, db);
  return {
    result,
    survives: Object.fromEntries(result.scenarios.map((s) => [s.id, s.survives])),
  };
}

describe('backupDrill', () => {
  it('lets a named volume survive nothing but a mistaken DROP TABLE', () => {
    const { survives, result } = drill({
      schedule: 'daily',
      destination: 'named-volume',
      retentionDays: 7,
    });
    expect(survives).toEqual({ 'compose-down-v': false, 'server-lost': false, 'drop-table': true });
    expect(result.scenarios[0]?.explanation).toContain('-v deletes');
  });

  it('lets a host directory survive down -v but not the server', () => {
    const { survives } = drill({
      schedule: 'daily',
      destination: 'host-directory',
      retentionDays: 7,
    });
    expect(survives).toEqual({ 'compose-down-v': true, 'server-lost': false, 'drop-table': true });
  });

  it('lets object storage survive everything', () => {
    const { survives } = drill({
      schedule: 'hourly',
      destination: 'object-storage',
      retentionDays: 7,
    });
    expect(Object.values(survives)).toEqual([true, true, true]);
  });

  it('reports the data that can be lost by schedule, and none without a backup', () => {
    const base = { destination: 'object-storage', retentionDays: 7 } as const;
    expect(drill({ ...base, schedule: 'hourly' }).result.maxDataLossHours).toBe(1);
    expect(drill({ ...base, schedule: 'daily' }).result.maxDataLossHours).toBe(24);
    const none = drill(null);
    expect(none.result.maxDataLossHours).toBeNull();
    expect(Object.values(none.survives)).toEqual([false, false, false]);
  });

  it('links every row to the documentation', () => {
    for (const scenario of drill(null).result.scenarios) {
      expect(scenario.docsUrl).toMatch(/^https:\/\//);
      expect(scenario.explanation).not.toBe('');
    }
  });
});
