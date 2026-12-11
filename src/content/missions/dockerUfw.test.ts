import { describe, expect, it } from 'vitest';
import { removeNode } from '../../engine/graph/operations';
import { unplaceService } from '../../engine/graph/topology';
import { createCounterRandom } from '../../engine/counterRandom';
import { allowPorts } from './builders';
import { dockerUfw } from './dockerUfw';
import { buildMission, progressOf, server, service } from './testing';

describe('mission 5: docker ignores ufw', () => {
  it('shows the ufw bypass at the start', () => {
    const goal = progressOf(dockerUfw, buildMission(dockerUfw)).goals.find(
      (g) => g.id === 'admin-closed',
    );
    expect(goal?.detail).toBe('It still reaches admin.');
  });

  it('is solved by publishing admin on 127.0.0.1', () => {
    const project = buildMission(dockerUfw);
    const admin = service(project, 'admin');
    const [publish] = admin.placement?.publish ?? [];
    if (publish === undefined) throw new Error('admin should be published');
    publish.hostAddress = '127.0.0.1';
    expect(progressOf(dockerUfw, project).complete).toBe(true);
  });

  it('is solved by removing the publication', () => {
    const project = buildMission(dockerUfw);
    const admin = service(project, 'admin');
    if (admin.placement === null) throw new Error('admin should be placed');
    admin.placement.publish = [];
    expect(progressOf(dockerUfw, project).complete).toBe(true);
  });

  it('is solved by turning on a cloud firewall that allows 22, 80 and 443', () => {
    const project = buildMission(dockerUfw);
    allowPorts(server(project, 'web-1'), 'cloudFirewall', [22, 80, 443], createCounterRandom());
    expect(progressOf(dockerUfw, project).complete).toBe(true);
  });

  it('is not solved by deleting or unplacing admin', () => {
    const deleted = buildMission(dockerUfw);
    removeNode(deleted.graph, service(deleted, 'admin').id);
    expect(progressOf(dockerUfw, deleted).complete).toBe(false);

    const unplaced = buildMission(dockerUfw);
    unplaceService(unplaced.graph, service(unplaced, 'admin').id);
    const progress = progressOf(dockerUfw, unplaced);
    expect(progress.complete).toBe(false);
    expect(progress.goals.find((g) => g.id === 'admin-deployed')?.done).toBe(false);
  });

  it('is not solved by a cloud firewall that allows nothing', () => {
    const project = buildMission(dockerUfw);
    server(project, 'web-1').cloudFirewall.enabled = true;
    const progress = progressOf(dockerUfw, project);
    expect(progress.complete).toBe(false);
    expect(progress.goals.find((g) => g.id === 'site-up')?.done).toBe(false);
  });
});
