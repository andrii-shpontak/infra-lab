import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../../engine/counterRandom';
import { removeNode } from '../../engine/graph/operations';
import { CLOUDFLARE_IPV4_RANGES } from '../../engine/net/cloudflare';
import type { LabProject } from '../../engine/model/types';
import { cloudflareFront } from './cloudflareFront';
import { allowPorts } from './builders';
import { buildMission, closePort, need, progressOf, server, service } from './testing';

function proxyRecord(project: LabProject): void {
  const [zone] = project.graph.dnsZones;
  const record = need(zone?.records[0], 'app record');
  record.proxied = true;
}

function hardenZone(project: LabProject): void {
  const [zone] = project.graph.dnsZones;
  const settings = need(zone?.cloudflare ?? undefined, 'cloudflare settings');
  settings.sslMode = 'strict';
  settings.alwaysUseHttps = true;
}

function lockOriginToCloudflare(project: LabProject): void {
  const web1 = server(project, 'web-1');
  closePort(web1, 80);
  closePort(web1, 443);
  for (const range of CLOUDFLARE_IPV4_RANGES) {
    allowPorts(web1, 'cloudFirewall', [443], createCounterRandom(), range);
  }
}

describe('mission 8: Cloudflare in front', () => {
  it('starts with a direct, DNS-only record and an open origin', () => {
    const goals = progressOf(cloudflareFront, buildMission(cloudflareFront)).goals;
    expect(goals.find((g) => g.id === 'through-cloudflare')?.detail).toContain(
      'not through Cloudflare',
    );
    expect(goals.find((g) => g.id === 'origin-closed')?.detail).toContain('still open');
  });

  it('is solved by proxying the record and allowing only Cloudflare ranges', () => {
    const project = buildMission(cloudflareFront);
    proxyRecord(project);
    expect(progressOf(cloudflareFront, project).complete).toBe(false);
    lockOriginToCloudflare(project);
    expect(progressOf(cloudflareFront, project).complete).toBe(false);
    hardenZone(project);
    const progress = progressOf(cloudflareFront, project);
    expect(progress.goals.filter((g) => !g.done)).toEqual([]);
    expect(progress.complete).toBe(true);
  });

  it('needs both Full (strict) and Always Use HTTPS', () => {
    const project = buildMission(cloudflareFront);
    proxyRecord(project);
    lockOriginToCloudflare(project);
    const [zone] = project.graph.dnsZones;
    const settings = need(zone?.cloudflare ?? undefined, 'cloudflare settings');
    settings.sslMode = 'strict';
    const strictOnly = progressOf(cloudflareFront, project).goals;
    expect(strictOnly.find((g) => g.id === 'full-strict')?.done).toBe(true);
    expect(strictOnly.find((g) => g.id === 'always-https')?.detail).toContain(
      'Always Use HTTPS is off',
    );
    settings.alwaysUseHttps = true;
    settings.sslMode = 'flexible';
    const flexible = progressOf(cloudflareFront, project);
    expect(flexible.goals.find((g) => g.id === 'full-strict')?.detail).toContain('Full (strict)');
    expect(flexible.complete).toBe(false);
  });

  it('is not solved by proxying alone', () => {
    const project = buildMission(cloudflareFront);
    proxyRecord(project);
    const progress = progressOf(cloudflareFront, project);
    expect(progress.goals.find((g) => g.id === 'through-cloudflare')?.done).toBe(true);
    expect(progress.complete).toBe(false);
  });

  it('is not solved by closing the origin entirely', () => {
    const project = buildMission(cloudflareFront);
    proxyRecord(project);
    const web1 = server(project, 'web-1');
    closePort(web1, 80);
    closePort(web1, 443);
    const progress = progressOf(cloudflareFront, project);
    expect(progress.complete).toBe(false);
    expect(progress.goals.find((g) => g.id === 'through-cloudflare')?.done).toBe(false);
  });

  it('is not solved by deleting hello or locking out SSH', () => {
    const deleted = buildMission(cloudflareFront);
    proxyRecord(deleted);
    lockOriginToCloudflare(deleted);
    hardenZone(deleted);
    removeNode(deleted.graph, service(deleted, 'hello').id);
    expect(progressOf(cloudflareFront, deleted).complete).toBe(false);

    const lockedOut = buildMission(cloudflareFront);
    proxyRecord(lockedOut);
    lockOriginToCloudflare(lockedOut);
    hardenZone(lockedOut);
    closePort(server(lockedOut, 'web-1'), 22);
    expect(progressOf(cloudflareFront, lockedOut).goals.find((g) => g.id === 'ssh')?.done).toBe(
      false,
    );
  });
});
