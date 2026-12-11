import { describe, expect, it } from 'vitest';
import { removeNode } from '../../engine/graph/operations';
import { scaling } from './scaling';
import { buildMission, doneGoals, need, progressOf, service } from './testing';

function configure(replicas: number, health: 'none' | 'passive' | 'active' = 'none') {
  const project = buildMission(scaling);
  const api = service(project, 'api');
  if (api.kind !== 'app') throw new Error('app expected');
  api.replicas = replicas;
  const caddy = service(project, 'caddy');
  if (caddy.kind !== 'proxy') throw new Error('proxy expected');
  caddy.loadBalancing.healthChecks = health;
  return { project, api, caddy };
}

describe('mission 9: one is not enough', () => {
  it('starts with a single overloaded replica', () => {
    const progress = progressOf(scaling, buildMission(scaling));
    const load = need(
      progress.goals.find((goal) => goal.id === 'load'),
      'load goal',
    );
    expect(load.done).toBe(false);
    expect(load.detail).toMatch(/At 150 rps.*fail.*p95/);
    expect(progress.goals.find((goal) => goal.id === 'replica-crash')?.done).toBe(false);
  });

  it('is solved by nine replicas and passive health checks', () => {
    const { project } = configure(9, 'passive');
    expect(progressOf(scaling, project).complete).toBe(true);
  });

  it('is solved with active health checks too, once api has a healthcheck', () => {
    const { project, api } = configure(9, 'active');
    api.healthcheck = { path: '/', intervalSec: 1 };
    expect(progressOf(scaling, project).complete).toBe(true);
  });

  it('is solved by giving fewer replicas more CPU', () => {
    const { project, api } = configure(3, 'passive');
    api.resources.cpu = 2;
    expect(progressOf(scaling, project).complete).toBe(true);
  });

  it('nine replicas without health checks handle the load but not the crash', () => {
    const { project } = configure(9);
    expect(doneGoals(scaling, project)).toContain('load');
    expect(doneGoals(scaling, project)).not.toContain('replica-crash');
    expect(progressOf(scaling, project).complete).toBe(false);
  });

  it('three replicas are not enough', () => {
    const { project } = configure(3, 'passive');
    expect(doneGoals(scaling, project)).not.toContain('load');
  });

  it('too many replicas exhaust the database connection limit', () => {
    const { project } = configure(14, 'passive');
    const load = need(
      progressOf(scaling, project).goals.find((goal) => goal.id === 'load'),
      'load goal',
    );
    expect(load.done).toBe(false);
    expect(load.detail).toContain('mostly 500: too many connections');
  });

  it('is not solved by deleting the database', () => {
    const { project } = configure(9, 'passive');
    removeNode(project.graph, service(project, 'postgres').id);
    const progress = progressOf(scaling, project);
    expect(progress.complete).toBe(false);
    expect(progress.goals.find((goal) => goal.id === 'api-database')?.done).toBe(false);
  });
});
