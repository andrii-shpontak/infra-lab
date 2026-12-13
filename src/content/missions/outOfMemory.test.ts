import { describe, expect, it } from 'vitest';
import { removeNode } from '../../engine/graph/operations';
import { outOfMemory } from './outOfMemory';
import { buildMission, doneGoals, need, progressOf, server, service } from './testing';

function configure(limitMb: number, serverMb: number) {
  const project = buildMission(outOfMemory);
  const api = service(project, 'api');
  if (api.kind !== 'app') throw new Error('app expected');
  api.resources.memoryMb = limitMb;
  server(project, 'web-1').size.memoryMb = serverMb;
  return { project, api };
}

const detail = (project: ReturnType<typeof buildMission>, id: string): string | null | undefined =>
  progressOf(outOfMemory, project).goals.find((goal) => goal.id === id)?.detail;

describe('mission 18: out of memory', () => {
  it('starts with api killed by its 256 MB limit on a 1 GB server', () => {
    const project = buildMission(outOfMemory);
    expect(server(project, 'web-1').size.memoryMb).toBe(1024);
    expect(doneGoals(outOfMemory, project)).toEqual([
      'postgres-running',
      'api-needs-memory',
      'api-database',
    ]);
    expect(detail(project, 'api-running')).toBe('api keeps restarting: OOMKilled (exit code 137)');
    expect(detail(project, 'site-up')).toContain('api keeps restarting');
  });

  it('is solved by a 700 MB limit on a 2 GB server', () => {
    const { project } = configure(700, 2048);
    const progress = progressOf(outOfMemory, project);
    expect(progress.goals.filter((goal) => !goal.done)).toEqual([]);
    expect(progress.complete).toBe(true);
  });

  it('is not solved by the limit alone: the host runs out and the kernel kills api', () => {
    const { project } = configure(700, 1024);
    expect(progressOf(outOfMemory, project).complete).toBe(false);
    expect(detail(project, 'api-running')).toContain('OOMKilled');
    expect(need(service(project, 'api'), 'api').name).toBe('api');
  });

  it('is not solved by the server alone: the 256 MB limit still kills api', () => {
    const { project } = configure(256, 4096);
    expect(doneGoals(outOfMemory, project)).not.toContain('api-running');
  });

  it('is not solved by shrinking what api needs', () => {
    const { project, api } = configure(256, 1024);
    api.performance.peakMemoryMb = 200;
    const progress = progressOf(outOfMemory, project);
    expect(progress.complete).toBe(false);
    expect(progress.goals.find((goal) => goal.id === 'api-needs-memory')?.done).toBe(false);
    expect(progress.goals.find((goal) => goal.id === 'api-running')?.done).toBe(true);
  });

  it('is not solved by deleting postgres', () => {
    const { project } = configure(700, 2048);
    removeNode(project.graph, service(project, 'postgres').id);
    expect(progressOf(outOfMemory, project).goals.find((g) => g.id === 'api-database')?.done).toBe(
      false,
    );
  });
});
