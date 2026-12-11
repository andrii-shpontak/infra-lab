import { describe, expect, it } from 'vitest';
import { removeNode } from '../../engine/graph/operations';
import { databaseHoles } from './databaseHoles';
import { publishPort } from './builders';
import { buildMission, closePort, progressOf, server, service } from './testing';

describe('mission 4: database holes', () => {
  it('reports the exposed database at the start', () => {
    const goal = progressOf(databaseHoles, buildMission(databaseHoles)).goals.find(
      (g) => g.id === 'audit-clean',
    );
    expect(goal?.detail).toContain('postgres on web-1 is reachable from the whole internet');
  });

  it('is solved by unpublishing postgres', () => {
    const project = buildMission(databaseHoles);
    const postgres = service(project, 'postgres');
    if (postgres.placement === null) throw new Error('postgres should be placed');
    postgres.placement.publish = [];
    expect(progressOf(databaseHoles, project).complete).toBe(true);
  });

  it('is solved by publishing on 127.0.0.1 and closing the firewall rule', () => {
    const project = buildMission(databaseHoles);
    const postgres = service(project, 'postgres');
    if (postgres.placement === null) throw new Error('postgres should be placed');
    postgres.placement.publish = [publishPort(5432, 5432, '127.0.0.1')];
    closePort(server(project, 'web-1'), 5432);
    expect(progressOf(databaseHoles, project).complete).toBe(true);
  });

  it('is solved by closing only the firewall rule', () => {
    const project = buildMission(databaseHoles);
    closePort(server(project, 'web-1'), 5432);
    expect(progressOf(databaseHoles, project).complete).toBe(true);
  });

  it('is not solved by deleting postgres', () => {
    const project = buildMission(databaseHoles);
    removeNode(project.graph, service(project, 'postgres').id);
    const progress = progressOf(databaseHoles, project);
    expect(progress.complete).toBe(false);
    expect(progress.goals.find((g) => g.id === 'api-database')?.done).toBe(false);
  });

  it('is not solved by closing the web ports as well', () => {
    const project = buildMission(databaseHoles);
    const web1 = server(project, 'web-1');
    web1.cloudFirewall.inbound = [];
    const progress = progressOf(databaseHoles, project);
    expect(progress.complete).toBe(false);
    expect(progress.goals.find((g) => g.id === 'site-up')?.done).toBe(false);
  });
});
