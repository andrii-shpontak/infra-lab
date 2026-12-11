import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../../engine/counterRandom';
import { createNode } from '../../engine/graph/factories';
import { connect, removeNode } from '../../engine/graph/operations';
import { placeService } from '../../engine/graph/topology';
import type { LabProject } from '../../engine/model/types';
import { publishPort } from './builders';
import { reverseProxy } from './reverseProxy';
import { buildMission, closePort, openPort, progressOf, server, service } from './testing';

function addProxy(project: LabProject): void {
  const random = createCounterRandom();
  const [environment] = project.graph.environments;
  if (environment === undefined) throw new Error('environment expected');
  const caddy = createNode(
    { kind: 'proxy', engine: 'caddy' },
    project.graph,
    random,
    environment.id,
  );
  if (caddy.kind !== 'proxy') throw new Error('proxy expected');
  project.graph.nodes.push(caddy);
  const web1 = server(project, 'web-1');
  placeService(project.graph, caddy.id, web1.id);
  if (caddy.placement) caddy.placement.publish = [publishPort(80), publishPort(443)];
  connect(project.graph, caddy.id, service(project, 'hello').id, random);
  const [route] = caddy.routes;
  if (route === undefined) throw new Error('route expected');
  route.host = 'app.example.com';
  openPort(web1, 80);
  openPort(web1, 443);
}

describe('mission 3: reverse proxy', () => {
  it('stops at the firewall on 443', () => {
    const goal = progressOf(reverseProxy, buildMission(reverseProxy)).goals.find(
      (g) => g.id === 'https-works',
    );
    expect(goal?.detail).toContain('blocks 443/tcp');
  });

  it('is solved by adding Caddy and unpublishing 3000', () => {
    const project = buildMission(reverseProxy);
    addProxy(project);
    expect(progressOf(reverseProxy, project).complete).toBe(false);
    const hello = service(project, 'hello');
    if (hello.placement === null) throw new Error('hello should be placed');
    hello.placement.publish = [];
    expect(progressOf(reverseProxy, project).complete).toBe(true);
  });

  it('is also solved by closing 3000 in the firewall only', () => {
    const project = buildMission(reverseProxy);
    addProxy(project);
    closePort(server(project, 'web-1'), 3000);
    expect(progressOf(reverseProxy, project).complete).toBe(true);
  });

  it('is not solved without a route for the host name', () => {
    const project = buildMission(reverseProxy);
    addProxy(project);
    const caddy = service(project, 'caddy');
    if (caddy.kind !== 'proxy') throw new Error('proxy expected');
    caddy.routes = [];
    closePort(server(project, 'web-1'), 3000);
    expect(progressOf(reverseProxy, project).complete).toBe(false);
  });

  it('is not solved by deleting hello', () => {
    const project = buildMission(reverseProxy);
    removeNode(project.graph, service(project, 'hello').id);
    expect(progressOf(reverseProxy, project).complete).toBe(false);
  });

  it('is not solved by closing everything', () => {
    const project = buildMission(reverseProxy);
    addProxy(project);
    const web1 = server(project, 'web-1');
    web1.cloudFirewall.inbound = [];
    expect(progressOf(reverseProxy, project).complete).toBe(false);
  });
});
