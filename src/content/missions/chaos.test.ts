import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../../engine/counterRandom';
import { connect, duplicateNode } from '../../engine/graph/operations';
import { placeService } from '../../engine/graph/topology';
import type { LabProject, ProxyHealthChecks } from '../../engine/model/types';
import { privateIp } from './builders';
import { chaos } from './chaos';
import { buildMission, doneGoals, need, progressOf, server, service } from './testing';

function addSecondApi(project: LabProject, health: ProxyHealthChecks): void {
  const random = createCounterRandom();
  const api = service(project, 'api');
  const copyId = duplicateNode(project.graph, api.id, random);
  const copy = need(
    project.graph.nodes.find((node) => node.id === copyId),
    'api-2',
  );
  const app2 = server(project, 'app-2');
  placeService(project.graph, copy.id, app2.id);
  if (copy.placement === null) throw new Error('api-2 should be placed');
  copy.placement.publish = [
    { hostAddress: privateIp(app2), hostPort: 3000, containerPort: 3000, protocol: 'tcp' },
  ];
  const caddy = service(project, 'caddy');
  if (caddy.kind !== 'proxy') throw new Error('proxy expected');
  connect(project.graph, caddy.id, copy.id, random);
  const route = need(
    caddy.routes.find((candidate) => candidate.targetId === copy.id),
    'route to api-2',
  );
  route.host = 'app.example.com';
  caddy.loadBalancing.healthChecks = health;
  if (health === 'active') {
    for (const node of [api, copy]) {
      if (node.kind === 'app') node.healthcheck = { path: '/', intervalSec: 2 };
    }
  }
}

describe('mission 11: lose a server, keep the site', () => {
  it('starts with one server for the whole pool', () => {
    const progress = progressOf(chaos, buildMission(chaos));
    expect(progress.goals.find((goal) => goal.id === 'two-servers')?.detail).toContain(
      'Only app-1 runs services behind caddy',
    );
    expect(progress.goals.find((goal) => goal.id === 'survives-outage')?.detail).toContain(
      'With app-1 down, 100%',
    );
    expect(doneGoals(chaos, buildMission(chaos))).toEqual(['site-up']);
  });

  it.each(['passive', 'active'] as const)(
    'is solved by a second api on app-2 with %s health checks',
    (health) => {
      const project = buildMission(chaos);
      addSecondApi(project, health);
      expect(progressOf(chaos, project).complete).toBe(true);
    },
  );

  it('a second api without health checks is not enough', () => {
    const project = buildMission(chaos);
    addSecondApi(project, 'none');
    const progress = progressOf(chaos, project);
    expect(progress.goals.find((goal) => goal.id === 'two-servers')?.done).toBe(true);
    expect(progress.goals.find((goal) => goal.id === 'survives-outage')?.detail).toMatch(
      /With app-\d down, \d+% of the requests/,
    );
    expect(progress.complete).toBe(false);
  });

  it('a second api that nothing routes to is not a pool member', () => {
    const project = buildMission(chaos);
    addSecondApi(project, 'passive');
    const caddy = service(project, 'caddy');
    if (caddy.kind !== 'proxy') throw new Error('proxy expected');
    caddy.routes = caddy.routes.filter(
      (route) => route.host !== 'app.example.com' || route.targetId === service(project, 'api').id,
    );
    expect(doneGoals(chaos, project)).not.toContain('two-servers');
  });

  it('is not solved by moving api next to the proxy', () => {
    const project = buildMission(chaos);
    placeService(project.graph, service(project, 'api').id, server(project, 'lb-1').id);
    const done = doneGoals(chaos, project);
    expect(done).not.toContain('two-servers');
    expect(done).not.toContain('survives-outage');
  });
});
