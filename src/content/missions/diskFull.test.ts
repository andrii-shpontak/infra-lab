import { describe, expect, it } from 'vitest';
import { diskFull } from './diskFull';
import { buildMission, doneGoals, progressOf, server, service } from './testing';

function configure() {
  const project = buildMission(diskFull);
  const api = service(project, 'api');
  const postgres = service(project, 'postgres');
  if (api.kind !== 'app' || postgres.kind !== 'database') throw new Error('unexpected kinds');
  return { project, api, postgres };
}

describe('mission 19: disk full', () => {
  it('starts with a full 40 GB disk and postgres crashing on ENOSPC', () => {
    const { project } = configure();
    const progress = progressOf(diskFull, project);
    expect(doneGoals(diskFull, project)).toEqual(['data-kept']);
    const detail = (id: string) => progress.goals.find((goal) => goal.id === id)?.detail;
    expect(detail('disk-below-limit')).toContain('api logs');
    expect(detail('postgres-running')).toBe('postgres keeps restarting: No space left on device');
    expect(detail('api-database')).toContain('postgres keeps restarting');
  });

  it('is solved by rotating the logs of api', () => {
    const { project, api } = configure();
    api.logging = { maxSizeMb: 10, maxFiles: 3 };
    expect(progressOf(diskFull, project).complete).toBe(true);
  });

  it('is not solved by a bigger disk alone: it frees postgres but the logs are still unbounded', () => {
    const { project } = configure();
    server(project, 'web-1').diskGb = 100;
    const done = doneGoals(diskFull, project);
    expect(done).toContain('disk-below-limit');
    expect(done).toContain('postgres-running');
    expect(done).not.toContain('logs-bounded');
    expect(progressOf(diskFull, project).complete).toBe(false);
  });

  it('is not solved by deleting the volume or shrinking it', () => {
    const volumeless = configure();
    volumeless.api.logging = { maxSizeMb: 10, maxFiles: 3 };
    volumeless.postgres.volume = null;
    expect(progressOf(diskFull, volumeless.project).complete).toBe(false);

    const smaller = configure();
    smaller.api.logging = { maxSizeMb: 10, maxFiles: 3 };
    smaller.postgres.volume = { sizeGb: 1 };
    expect(progressOf(diskFull, smaller.project).complete).toBe(false);
  });
});
