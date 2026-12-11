import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../../engine/counterRandom';
import { createPrivateNetwork } from '../../engine/graph/factories';
import { removeNode } from '../../engine/graph/operations';
import { addNetwork, attachHost, placeService } from '../../engine/graph/topology';
import type { LabProject } from '../../engine/model/types';
import { publishPort } from './builders';
import { twoMachines } from './twoMachines';
import { buildMission, need, progressOf, server, service } from './testing';

function movePostgresPrivately(project: LabProject, publishOn: 'private' | 'public'): void {
  const random = createCounterRandom();
  const network = createPrivateNetwork('vpc', 'hetzner', project.graph, random);
  addNetwork(project.graph, network);
  const app1 = server(project, 'app-1');
  const db1 = server(project, 'db-1');
  attachHost(project.graph, app1.id, network.id);
  attachHost(project.graph, db1.id, network.id);
  const postgres = service(project, 'postgres');
  placeService(project.graph, postgres.id, db1.id);
  const ip = need(db1.interfaces[0], 'db-1 interface').ip;
  if (postgres.placement === null) throw new Error('postgres should be placed');
  postgres.placement.publish = [publishPort(5432, 5432, publishOn === 'private' ? ip : '0.0.0.0')];
  const api = service(project, 'api');
  const url = need(
    api.variables.find((variable) => variable.key === 'DATABASE_URL'),
    'DATABASE_URL',
  );
  url.value = `postgresql://\${{postgres.POSTGRES_USER}}:\${{postgres.POSTGRES_PASSWORD}}@${ip}:5432/\${{postgres.POSTGRES_DB}}`;
}

describe('mission 7: two machines', () => {
  it('starts with everything on app-1', () => {
    const progress = progressOf(twoMachines, buildMission(twoMachines));
    expect(progress.goals.find((g) => g.id === 'separate-servers')?.detail).toBe(
      'postgres still runs on app-1, like api.',
    );
  });

  it('is solved by a private network and a private publication', () => {
    const project = buildMission(twoMachines);
    movePostgresPrivately(project, 'private');
    const progress = progressOf(twoMachines, project);
    expect(progress.goals.filter((g) => !g.done)).toEqual([]);
    expect(progress.complete).toBe(true);
  });

  it('is not solved when postgres is published on 0.0.0.0', () => {
    const project = buildMission(twoMachines);
    movePostgresPrivately(project, 'public');
    const progress = progressOf(twoMachines, project);
    expect(progress.complete).toBe(false);
    expect(progress.goals.find((g) => g.id === 'db-closed')?.done).toBe(false);
  });

  it('is not solved by moving postgres without a private network', () => {
    const project = buildMission(twoMachines);
    placeService(project.graph, service(project, 'postgres').id, server(project, 'db-1').id);
    const progress = progressOf(twoMachines, project);
    expect(progress.complete).toBe(false);
    expect(progress.goals.find((g) => g.id === 'separate-servers')?.done).toBe(true);
    expect(progress.goals.find((g) => g.id === 'private-link')?.done).toBe(false);
  });

  it('is not solved by deleting postgres', () => {
    const project = buildMission(twoMachines);
    removeNode(project.graph, service(project, 'postgres').id);
    expect(progressOf(twoMachines, project).complete).toBe(false);
  });
});
