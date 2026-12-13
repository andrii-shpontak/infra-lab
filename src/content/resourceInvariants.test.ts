import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../engine/counterRandom';
import { hostDisk } from '../engine/resources/disk';
import { containerState } from '../engine/resources/state';
import { MISSIONS } from './missions';
import { buildMission } from './missions/testing';
import { PROJECT_TEMPLATES } from './templates';
import type { LabProject } from '../engine/model/types';

/** These missions are built to start with an OOM or a full disk. */
const NEW_IN_V7 = new Set(['out-of-memory', 'disk-full', 'backups-that-survive']);

function expectHealthy(project: LabProject): void {
  const { graph } = project;
  for (const node of graph.nodes) {
    expect(containerState(graph, node), node.name).toEqual({ status: 'running' });
  }
  for (const host of graph.hosts) {
    expect(hostDisk(graph, host).almostFull, host.name).toBe(false);
  }
}

describe('resource model leaves existing content alone', () => {
  it.each(PROJECT_TEMPLATES.map((template) => [template.id, template] as const))(
    'template %s starts without an OOM or a full disk',
    (_id, template) => {
      expectHealthy(template.build(createCounterRandom(), new Date('2026-01-01T00:00:00Z')));
    },
  );

  it.each(
    MISSIONS.filter((mission) => !NEW_IN_V7.has(mission.id)).map(
      (mission) => [mission.id, mission] as const,
    ),
  )('mission %s starts without an OOM or a full disk', (_id, mission) => {
    expectHealthy(buildMission(mission));
  });
});
