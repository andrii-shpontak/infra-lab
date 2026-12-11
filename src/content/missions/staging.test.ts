import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../../engine/counterRandom';
import { addEnvironment } from '../../engine/environments/environments';
import { removeNode } from '../../engine/graph/operations';
import type { LabProject } from '../../engine/model/types';
import { staging } from './staging';
import { buildMission, need, progressOf, service } from './testing';

function createStaging(project: LabProject, placement: 'new-servers' | 'same-servers'): void {
  const [production] = project.graph.environments;
  if (production === undefined) throw new Error('production expected');
  const result = addEnvironment(
    project.graph,
    { name: 'staging', tier: 'staging', cloneFrom: production.id, placement },
    createCounterRandom(),
  );
  if ('error' in result) throw new Error(result.error);
}

function finishStaging(project: LabProject): void {
  const caddy = service(project, 'caddy', 'staging');
  if (caddy.kind !== 'proxy') throw new Error('proxy expected');
  for (const route of caddy.routes) route.host = 'api.stage.example.com';
  const api = service(project, 'api', 'staging');
  const secret = need(
    api.variables.find((variable) => variable.key === 'JWT_SECRET'),
    'JWT_SECRET',
  );
  secret.value = 'a-new-staging-secret';
  const postgres = service(project, 'postgres', 'staging');
  const password = need(
    postgres.variables.find((variable) => variable.key === 'POSTGRES_PASSWORD'),
    'POSTGRES_PASSWORD',
  );
  password.value = 'a-new-staging-password';
  const host = need(
    project.graph.hosts.find((candidate) => candidate.id === caddy.placement?.hostId),
    'staging server',
  );
  const [zone] = project.graph.dnsZones;
  if (zone === undefined) throw new Error('zone expected');
  zone.records.push({
    id: 'staging-record',
    name: 'api.stage',
    type: 'A',
    value: need(host.publicIp ?? undefined, 'staging IP'),
    ttl: 1,
    proxied: false,
  });
}

describe('mission 6: staging', () => {
  it('starts with production only', () => {
    const project = buildMission(staging);
    expect(progressOf(staging, project).goals.find((g) => g.id === 'audit-clean')?.detail).toBe(
      'There is no staging environment yet.',
    );
  });

  it('is solved by a copy on new servers with its own host name, record and secrets', () => {
    const project = buildMission(staging);
    createStaging(project, 'new-servers');
    expect(progressOf(staging, project).complete).toBe(false);
    finishStaging(project);
    const progress = progressOf(staging, project);
    expect(progress.goals.filter((g) => !g.done)).toEqual([]);
    expect(progress.complete).toBe(true);
  });

  it('flags a raw copy: same secrets, old route host', () => {
    const project = buildMission(staging);
    createStaging(project, 'new-servers');
    const goals = progressOf(staging, project).goals;
    expect(goals.find((g) => g.id === 'audit-clean')?.detail).toBeTruthy();
    expect(goals.find((g) => g.id === 'staging-url')?.done).toBe(false);
    expect(goals.find((g) => g.id === 'production-up')?.done).toBe(true);
  });

  it('is not solved by a copy that shares the production servers', () => {
    const project = buildMission(staging);
    createStaging(project, 'same-servers');
    finishStaging(project);
    expect(progressOf(staging, project).complete).toBe(false);
  });

  it('is not solved by deleting production to make room', () => {
    const project = buildMission(staging);
    createStaging(project, 'new-servers');
    finishStaging(project);
    for (const name of ['caddy', 'api', 'postgres']) {
      removeNode(project.graph, service(project, name, 'production').id);
    }
    const progress = progressOf(staging, project);
    expect(progress.complete).toBe(false);
    expect(progress.goals.find((g) => g.id === 'production-up')?.done).toBe(false);
  });

  it('is not solved by dropping staging postgres', () => {
    const project = buildMission(staging);
    createStaging(project, 'new-servers');
    finishStaging(project);
    removeNode(project.graph, service(project, 'postgres', 'staging').id);
    expect(progressOf(staging, project).complete).toBe(false);
  });
});
