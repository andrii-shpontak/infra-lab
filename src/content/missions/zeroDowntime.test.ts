import { describe, expect, it } from 'vitest';
import type { DeployStrategy, MigrationStyle } from '../../engine/model/types';
import { zeroDowntime } from './zeroDowntime';
import { buildMission, doneGoals, need, progressOf, service } from './testing';

function release(
  strategy: DeployStrategy,
  migration: MigrationStyle,
  options: { healthcheck: boolean; activeChecks?: boolean },
) {
  const project = buildMission(zeroDowntime);
  const api = service(project, 'api');
  if (api.kind !== 'app') throw new Error('app expected');
  api.release = { strategy, migration };
  api.healthcheck = options.healthcheck ? { path: '/health', intervalSec: 5 } : null;
  const caddy = service(project, 'caddy');
  if (caddy.kind !== 'proxy') throw new Error('proxy expected');
  caddy.loadBalancing.healthChecks =
    (options.activeChecks ?? options.healthcheck) ? 'active' : 'none';
  return project;
}

describe('mission 10: deploy without dropping requests', () => {
  it('fails both goals with recreate and a breaking migration', () => {
    const progress = progressOf(zeroDowntime, buildMission(zeroDowntime));
    const clean = need(
      progress.goals.find((goal) => goal.id === 'clean-deploy'),
      'clean goal',
    );
    expect(clean.done).toBe(false);
    expect(clean.detail).toContain('recreate with a breaking migration');
    expect(progress.goals.find((goal) => goal.id === 'broken-release')?.done).toBe(false);
  });

  it.each(['rolling', 'blue-green', 'canary'] as const)(
    'is solved by %s with a healthcheck and expand-contract',
    (strategy) => {
      const project = release(strategy, 'expand-contract', { healthcheck: true });
      expect(progressOf(zeroDowntime, project).complete).toBe(true);
    },
  );

  it('a Docker healthcheck alone does not protect the traffic: the proxy needs active health checks', () => {
    for (const strategy of ['rolling', 'canary'] as const) {
      const project = release(strategy, 'expand-contract', {
        healthcheck: true,
        activeChecks: false,
      });
      const progress = progressOf(zeroDowntime, project);
      const clean = progress.goals.find((goal) => goal.id === 'clean-deploy');
      expect(clean?.done).toBe(false);
      expect(doneGoals(zeroDowntime, project)).not.toContain('broken-release');
    }
  });

  it('rolling with a healthcheck is still not enough with a breaking migration', () => {
    const project = release('rolling', 'breaking', { healthcheck: true });
    expect(doneGoals(zeroDowntime, project)).not.toContain('clean-deploy');
  });

  it('expand-contract alone does not save a recreate deploy', () => {
    const project = release('recreate', 'expand-contract', { healthcheck: true });
    expect(doneGoals(zeroDowntime, project)).not.toContain('clean-deploy');
    expect(doneGoals(zeroDowntime, project)).not.toContain('broken-release');
  });

  it('rolling without a healthcheck still drops requests and ships a broken release', () => {
    const project = release('rolling', 'expand-contract', { healthcheck: false });
    const done = doneGoals(zeroDowntime, project);
    expect(done).not.toContain('clean-deploy');
    expect(done).not.toContain('broken-release');
  });

  it('a canary without a healthcheck catches the broken release but still drops requests', () => {
    const project = release('canary', 'expand-contract', { healthcheck: false });
    const done = doneGoals(zeroDowntime, project);
    expect(done).not.toContain('clean-deploy');
    expect(done).not.toContain('broken-release');
  });

  it('is not solved by dropping the migration', () => {
    const project = release('rolling', 'none', { healthcheck: true });
    const progress = progressOf(zeroDowntime, project);
    expect(progress.goals.find((goal) => goal.id === 'migration-kept')?.done).toBe(false);
    expect(progress.complete).toBe(false);
  });
});
