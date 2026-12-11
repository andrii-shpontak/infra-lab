import { describe, expect, it } from 'vitest';
import { removeNode } from '../../engine/graph/operations';
import { unplaceService } from '../../engine/graph/topology';
import type { LabProject } from '../../engine/model/types';
import { publicIp } from './builders';
import { debugFromTerminal } from './debugFromTerminal';
import { buildMission, closePort, need, openPort, progressOf, server, service } from './testing';

function fixDns(project: LabProject): void {
  const record = need(
    project.graph.dnsZones.flatMap((zone) => zone.records).find((r) => r.name === 'app'),
    'app record',
  );
  record.value = publicIp(server(project, 'web-1'));
}

function fixFirewall(project: LabProject): void {
  openPort(server(project, 'web-1'), 443);
}

function fixRoute(project: LabProject): void {
  const caddy = service(project, 'caddy');
  if (caddy.kind !== 'proxy') throw new Error('proxy expected');
  for (const route of caddy.routes) route.targetPort = 3000;
}

const doneIds = (project: LabProject): string[] =>
  progressOf(debugFromTerminal, project)
    .goals.filter((goal) => goal.done)
    .map((goal) => goal.id);

describe('mission 16: debug from the terminal', () => {
  it('starts with all three faults reported by their own goals', () => {
    const { goals } = progressOf(debugFromTerminal, buildMission(debugFromTerminal));
    const detail = (id: string) => goals.find((g) => g.id === id)?.detail;
    expect(detail('dns-fixed')).toContain('198.51.100.77');
    expect(detail('firewall-fixed')).toContain('443');
    expect(detail('route-fixed')).not.toBeNull();
  });

  it('is solved by fixing the record, the cloud firewall and the route port', () => {
    const project = buildMission(debugFromTerminal);
    fixDns(project);
    fixFirewall(project);
    expect(progressOf(debugFromTerminal, project).complete).toBe(false);
    fixRoute(project);
    const progress = progressOf(debugFromTerminal, project);
    expect(progress.goals.filter((g) => !g.done)).toEqual([]);
    expect(progress.complete).toBe(true);
  });

  it('marks each fault done on its own', () => {
    const dns = buildMission(debugFromTerminal);
    fixDns(dns);
    expect(doneIds(dns)).toContain('dns-fixed');
    expect(doneIds(dns)).not.toContain('firewall-fixed');
    expect(doneIds(dns)).not.toContain('route-fixed');

    const firewall = buildMission(debugFromTerminal);
    fixFirewall(firewall);
    expect(doneIds(firewall)).toContain('firewall-fixed');
    expect(doneIds(firewall)).not.toContain('dns-fixed');

    const route = buildMission(debugFromTerminal);
    fixRoute(route);
    expect(doneIds(route)).toContain('route-fixed');
    expect(doneIds(route)).not.toContain('site-up');
  });

  it('is not solved when one fault is left', () => {
    for (const skip of ['dns', 'firewall', 'route']) {
      const project = buildMission(debugFromTerminal);
      if (skip !== 'dns') fixDns(project);
      if (skip !== 'firewall') fixFirewall(project);
      if (skip !== 'route') fixRoute(project);
      expect(progressOf(debugFromTerminal, project).complete).toBe(false);
    }
  });

  it('leaves ufw alone: it already allows 443', () => {
    const rules = server(buildMission(debugFromTerminal), 'web-1').hostFirewall.inbound;
    expect(rules.map((rule) => rule.ports.from)).toContain(443);
  });

  it('does not count a closed SSH door or a deleted proxy', () => {
    const noSsh = buildMission(debugFromTerminal);
    fixDns(noSsh);
    fixFirewall(noSsh);
    fixRoute(noSsh);
    closePort(server(noSsh, 'web-1'), 22);
    expect(progressOf(debugFromTerminal, noSsh).complete).toBe(false);

    const deleted = buildMission(debugFromTerminal);
    removeNode(deleted.graph, service(deleted, 'caddy').id);
    expect(progressOf(debugFromTerminal, deleted).complete).toBe(false);

    const unplaced = buildMission(debugFromTerminal);
    unplaceService(unplaced.graph, service(unplaced, 'api').id);
    expect(doneIds(unplaced)).not.toContain('stack-deployed');
  });
});
