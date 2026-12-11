import { describe, expect, it } from 'vitest';
import type { LabProject } from '../../engine/model/types';
import { addCloudflared, deploy, routeTo } from './builders';
import {
  buildMission,
  closePort,
  learnerRandom,
  need,
  progressOf,
  server,
  service,
} from './testing';
import { zeroOpenPorts } from './zeroOpenPorts';

function addTunnel(project: LabProject): void {
  const random = learnerRandom();
  const connector = addCloudflared(project, random, { x: 60, y: 300 });
  const hello = service(project, 'hello');
  routeTo(project, random, connector, hello, 'app.example.com');
  deploy(project, connector, server(project, 'web-1'));
  const [zone] = project.graph.dnsZones;
  const record = need(zone?.records[0], 'app record');
  record.type = 'CNAME';
  record.value = `${connector.id}.cfargotunnel.com`;
}

function closeWeb(project: LabProject): void {
  const web1 = server(project, 'web-1');
  closePort(web1, 80);
  closePort(web1, 443);
}

describe('mission 13: Zero open ports', () => {
  it('starts proxied but with the origin open and no tunnel', () => {
    const goals = progressOf(zeroOpenPorts, buildMission(zeroOpenPorts)).goals;
    expect(goals.find((g) => g.id === 'through-tunnel')?.detail).toBe(
      'The request does not use a Cloudflare Tunnel.',
    );
    expect(goals.find((g) => g.id === 'https-closed')?.detail).toContain('still open');
    expect(goals.find((g) => g.id === 'ssh')?.done).toBe(true);
  });

  it('is solved by a tunnel and closing every web port', () => {
    const project = buildMission(zeroOpenPorts);
    addTunnel(project);
    closeWeb(project);
    const progress = progressOf(zeroOpenPorts, project);
    expect(progress.goals.filter((g) => !g.done)).toEqual([]);
    expect(progress.complete).toBe(true);
  });

  it('is not solved by the tunnel alone', () => {
    const project = buildMission(zeroOpenPorts);
    addTunnel(project);
    const progress = progressOf(zeroOpenPorts, project);
    expect(progress.goals.find((g) => g.id === 'through-tunnel')?.done).toBe(true);
    expect(progress.complete).toBe(false);
  });

  it('is not solved by closing the ports without a tunnel', () => {
    const project = buildMission(zeroOpenPorts);
    closeWeb(project);
    const progress = progressOf(zeroOpenPorts, project);
    expect(progress.goals.find((g) => g.id === 'through-tunnel')?.done).toBe(false);
    expect(progress.complete).toBe(false);
  });

  it('is not solved by locking SSH out', () => {
    const project = buildMission(zeroOpenPorts);
    addTunnel(project);
    closeWeb(project);
    closePort(server(project, 'web-1'), 22);
    expect(progressOf(zeroOpenPorts, project).goals.find((g) => g.id === 'ssh')?.done).toBe(false);
  });
});
