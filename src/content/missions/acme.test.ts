import { describe, expect, it } from 'vitest';
import { removeNode } from '../../engine/graph/operations';
import type { LabProject } from '../../engine/model/types';
import { publicIp } from './builders';
import { acme } from './acme';
import { buildMission, closePort, need, openPort, progressOf, server, service } from './testing';

function fixDns(project: LabProject): void {
  const record = need(
    project.graph.dnsZones.flatMap((zone) => zone.records).find((r) => r.name === 'shop'),
    'shop record',
  );
  record.value = publicIp(server(project, 'web-1'));
}

function openHttp(project: LabProject): void {
  openPort(server(project, 'web-1'), 80);
}

const detail = (project: LabProject, id: string): string | null | undefined =>
  progressOf(acme, project).goals.find((goal) => goal.id === id)?.detail;

describe('mission 17: certificate will not issue', () => {
  it('starts unsolved, with the stale record in the reported error', () => {
    const project = buildMission(acme);
    const progress = progressOf(acme, project);
    expect(progress.complete).toBe(false);
    expect(progress.goals.filter((goal) => goal.done).map((goal) => goal.id)).toEqual([
      'ssh',
      'stack-deployed',
    ]);
    expect(detail(project, 'certificate-issued')).toContain(
      '198.51.100.77: Timeout during connect',
    );
    expect(detail(project, 'site-up')).toContain('No server in this project has 198.51.100.77');
  });

  it('is solved by pointing DNS at web-1 and opening port 80', () => {
    const project = buildMission(acme);
    fixDns(project);
    openHttp(project);
    const progress = progressOf(acme, project);
    expect(progress.goals.filter((goal) => !goal.done)).toEqual([]);
    expect(progress.complete).toBe(true);
  });

  it('is not solved by DNS alone: port 80 still times out', () => {
    const project = buildMission(acme);
    fixDns(project);
    expect(progressOf(acme, project).complete).toBe(false);
    expect(detail(project, 'certificate-issued')).toContain('Timeout during connect');
    expect(detail(project, 'site-up')).toContain("Let's Encrypt could not validate");
  });

  it('is not solved by the firewall alone: the record still points at the old server', () => {
    const project = buildMission(acme);
    openHttp(project);
    expect(progressOf(acme, project).complete).toBe(false);
    expect(detail(project, 'certificate-issued')).toContain('198.51.100.77');
  });

  it('does not count a closed SSH door or a deleted stack', () => {
    const noSsh = buildMission(acme);
    fixDns(noSsh);
    openHttp(noSsh);
    closePort(server(noSsh, 'web-1'), 22);
    expect(progressOf(acme, noSsh).complete).toBe(false);

    const deleted = buildMission(acme);
    removeNode(deleted.graph, service(deleted, 'nginx').id);
    expect(progressOf(acme, deleted).complete).toBe(false);
  });
});
