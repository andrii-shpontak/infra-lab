import { describe, expect, it } from 'vitest';
import { removeNode } from '../../engine/graph/operations';
import { localhostTrap } from './localhostTrap';
import { buildMission, closePort, progressOf, server, service } from './testing';

describe('mission 2: localhost trap', () => {
  it('fails inside the container', () => {
    const goal = progressOf(localhostTrap, buildMission(localhostTrap)).goals.find(
      (g) => g.id === 'hello-open',
    );
    expect(goal?.detail).toBe('hello listens on 127.0.0.1:3000');
  });

  it('is solved by listening on 0.0.0.0', () => {
    const project = buildMission(localhostTrap);
    const hello = service(project, 'hello');
    const [listen] = hello.listen;
    if (listen === undefined) throw new Error('hello should listen');
    listen.address = '0.0.0.0';
    expect(progressOf(localhostTrap, project).complete).toBe(true);
  });

  it('is not solved by deleting hello', () => {
    const project = buildMission(localhostTrap);
    removeNode(project.graph, service(project, 'hello').id);
    expect(progressOf(localhostTrap, project).complete).toBe(false);
  });

  it('is not solved by closing the firewall', () => {
    const project = buildMission(localhostTrap);
    closePort(server(project, 'web-1'), 3000);
    closePort(server(project, 'web-1'), 22);
    expect(progressOf(localhostTrap, project).complete).toBe(false);
  });
});
