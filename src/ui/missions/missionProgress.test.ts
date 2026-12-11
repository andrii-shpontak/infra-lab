import { describe, expect, it } from 'vitest';
import { firstDeploy } from '../../content/missions/firstDeploy';
import { localhostTrap } from '../../content/missions/localhostTrap';
import { buildMission } from '../../content/missions/testing';
import { progressFor } from './missionProgress';

describe('progressFor', () => {
  it('evaluates a graph once per mission and reuses the result', () => {
    const { graph } = buildMission(firstDeploy);
    const first = progressFor(firstDeploy, graph);
    expect(progressFor(firstDeploy, graph)).toBe(first);
    expect(first.complete).toBe(false);
    expect(progressFor(localhostTrap, graph)).not.toBe(first);
  });

  it('evaluates again for a new graph reference', () => {
    const { graph } = buildMission(firstDeploy);
    const first = progressFor(firstDeploy, graph);
    expect(progressFor(firstDeploy, structuredClone(graph))).not.toBe(first);
  });
});
