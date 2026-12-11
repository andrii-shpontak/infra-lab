import { describe, expect, it } from 'vitest';
import { removeNode } from '../../engine/graph/operations';
import { publishPort } from './builders';
import { firstDeploy } from './firstDeploy';
import { buildMission, closePort, openPort, progressOf, server, service } from './testing';

describe('mission 1: first deploy', () => {
  it('fails at the cloud firewall first', () => {
    const goal = progressOf(firstDeploy, buildMission(firstDeploy)).goals.find(
      (g) => g.id === 'hello-open',
    );
    expect(goal?.detail).toContain('Cloud Firewall on web-1 blocks 3000/tcp');
  });

  it('is solved by publishing 3000 and opening it in the cloud firewall', () => {
    const project = buildMission(firstDeploy);
    const hello = service(project, 'hello');
    if (hello.placement === null) throw new Error('hello should be placed');
    hello.placement.publish = [publishPort(3000)];
    expect(progressOf(firstDeploy, project).complete).toBe(false);
    openPort(server(project, 'web-1'), 3000);
    expect(progressOf(firstDeploy, project).complete).toBe(true);
  });

  it('is also solved by turning the cloud firewall off', () => {
    const project = buildMission(firstDeploy);
    const hello = service(project, 'hello');
    if (hello.placement === null) throw new Error('hello should be placed');
    hello.placement.publish = [publishPort(3000)];
    server(project, 'web-1').cloudFirewall.enabled = false;
    expect(progressOf(firstDeploy, project).complete).toBe(true);
  });

  it('is not solved by deleting hello', () => {
    const project = buildMission(firstDeploy);
    removeNode(project.graph, service(project, 'hello').id);
    expect(progressOf(firstDeploy, project).complete).toBe(false);
  });

  it('is not solved by closing everything, SSH included', () => {
    const project = buildMission(firstDeploy);
    const hello = service(project, 'hello');
    if (hello.placement === null) throw new Error('hello should be placed');
    hello.placement.publish = [publishPort(3000)];
    openPort(server(project, 'web-1'), 3000);
    closePort(server(project, 'web-1'), 22);
    const progress = progressOf(firstDeploy, project);
    expect(progress.complete).toBe(false);
    expect(progress.goals.find((g) => g.id === 'ssh')?.done).toBe(false);
  });
});
