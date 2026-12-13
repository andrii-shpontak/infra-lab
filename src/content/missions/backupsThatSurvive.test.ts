import { describe, expect, it } from 'vitest';
import { removeNode } from '../../engine/graph/operations';
import type { DatabaseBackup } from '../../engine/model/types';
import { backupsThatSurvive } from './backupsThatSurvive';
import { buildMission, doneGoals, progressOf, service } from './testing';

function configure(backup: DatabaseBackup | null) {
  const project = buildMission(backupsThatSurvive);
  const postgres = service(project, 'postgres');
  if (postgres.kind !== 'database') throw new Error('database expected');
  postgres.backup = backup;
  return { project, postgres };
}

describe('mission 20: backups that survive', () => {
  it('starts with a daily backup in a named volume that dies with the stack', () => {
    const project = buildMission(backupsThatSurvive);
    expect(doneGoals(backupsThatSurvive, project)).toEqual([
      'disk-below-limit',
      'api-database',
      'site-up',
    ]);
    const progress = progressOf(backupsThatSurvive, project);
    const detail = (id: string) => progress.goals.find((goal) => goal.id === id)?.detail;
    expect(detail('survives-down-v')).toContain('-v deletes');
    expect(detail('one-hour')).toContain('24 hours');
  });

  it('is solved by hourly dumps into object storage', () => {
    const { project } = configure({
      schedule: 'hourly',
      destination: 'object-storage',
      retentionDays: 7,
    });
    expect(progressOf(backupsThatSurvive, project).complete).toBe(true);
  });

  it('keeps only a few staged dumps on the server, whatever the off-site retention', () => {
    const { project } = configure({
      schedule: 'hourly',
      destination: 'object-storage',
      retentionDays: 30,
    });
    expect(doneGoals(backupsThatSurvive, project)).toContain('disk-below-limit');
    expect(progressOf(backupsThatSurvive, project).complete).toBe(true);
  });

  it('is not solved by a host directory: it survives down -v but not the server', () => {
    const { project } = configure({
      schedule: 'daily',
      destination: 'host-directory',
      retentionDays: 7,
    });
    const done = doneGoals(backupsThatSurvive, project);
    expect(done).toContain('survives-down-v');
    expect(done).not.toContain('survives-server-loss');
  });

  it('fills the disk with hourly dumps on the server: 168 dumps of 1 GB', () => {
    const { project } = configure({
      schedule: 'hourly',
      destination: 'host-directory',
      retentionDays: 7,
    });
    const goal = progressOf(backupsThatSurvive, project).goals.find(
      (candidate) => candidate.id === 'disk-below-limit',
    );
    expect(goal?.done).toBe(false);
    expect(goal?.detail).toContain('168 GB');
    expect(doneGoals(backupsThatSurvive, project)).not.toContain('api-database');
  });

  it('is not solved by deleting the database or removing the backup', () => {
    const { project } = configure({
      schedule: 'hourly',
      destination: 'object-storage',
      retentionDays: 7,
    });
    removeNode(project.graph, service(project, 'postgres').id);
    expect(progressOf(backupsThatSurvive, project).complete).toBe(false);
    expect(doneGoals(backupsThatSurvive, configure(null).project)).not.toContain('one-hour');
  });
});
