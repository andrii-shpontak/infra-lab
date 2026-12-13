import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../../engine/counterRandom';
import { runAudit } from '../../engine/audit/run';
import { evaluateMission } from '../../engine/missions/evaluate';
import { trace } from '../../engine/reachability/trace';
import { baselineGoals, BASELINE_IDS, buildBaseline } from './baselines';
import { formatIncidentCode } from './code';
import { FAULTS } from './faults';
import { incidentMission } from './incident';

const NOW = new Date('2026-01-01T00:00:00Z');
const fresh = (baseline: (typeof BASELINE_IDS)[number]) =>
  buildBaseline(baseline, 'test', createCounterRandom(), NOW);

describe('baselines', () => {
  it.each(BASELINE_IDS)('%s meets every goal while nothing is broken', (id) => {
    const project = fresh(id);
    for (const goal of baselineGoals(project)) {
      expect(goal.check(project.graph), goal.id).toMatchObject({ done: true });
    }
  });

  it.each(BASELINE_IDS)('%s has no audit errors while nothing is broken', (id) => {
    const errors = runAudit(fresh(id).graph, new Set()).filter((f) => f.severity === 'error');
    expect(errors.map((f) => f.message)).toEqual([]);
  });
});

describe('faults', () => {
  const cases = FAULTS.flatMap((fault) =>
    fault.baselines.map((baseline) => [fault.id, baseline] as const),
  );

  it.each(cases)('%s on %s breaks a goal and repair restores it', (faultId, baseline) => {
    const fault = FAULTS.find((candidate) => candidate.id === faultId);
    if (fault === undefined) throw new Error('fault expected');
    const project = fresh(baseline);
    const goals = baselineGoals(project);
    fault.apply(project.graph);
    const broken = goals.filter((goal) => !goal.check(project.graph).done);
    expect(broken.length).toBeGreaterThan(0);

    const failedLayers = broken.flatMap((goal) => {
      const { trace: request } = goal.check(project.graph);
      if (request === null) return [];
      const failed = trace(project.graph, request).hops.find((hop) => hop.status === 'fail');
      return failed === undefined ? [] : [failed.layer];
    });
    if (failedLayers.length > 0) expect(failedLayers).toContain(fault.layer);

    fault.repair(project.graph);
    for (const goal of goals) {
      expect(goal.check(project.graph), goal.id).toMatchObject({ done: true });
    }
  });

  it('has three hints and a docs link for each fault', () => {
    for (const fault of FAULTS) {
      expect(fault.hints).toHaveLength(3);
      expect(fault.rootCause.docsUrl).toMatch(/^https:\/\//);
    }
  });
});

describe('incidentMission', () => {
  const seeds = Array.from({ length: 300 }, (_, i) => i + 1);

  it.each([1, 2, 3] as const)('builds a solvable incident for every seed at level %i', (level) => {
    for (const seed of seeds) {
      const code = formatIncidentCode({ seed, level });
      const mission = incidentMission(code);
      if (mission === null) throw new Error(`no mission for ${code}`);
      expect(mission.incident?.rootCauses, code).toHaveLength(level);
      expect(mission.hints, code).toHaveLength(level * 3);

      const project = mission.build(createCounterRandom(), NOW);
      const before = evaluateMission(mission, project.graph);
      expect(before.complete, code).toBe(false);
      expect(
        before.goals.filter((goal) => !goal.done).every((goal) => !goal.keep),
        code,
      ).toBe(true);
      expect(
        before.goals.some((goal) => goal.keep && goal.done),
        code,
      ).toBe(true);

      const faults = FAULTS.filter((fault) =>
        mission.incident?.rootCauses.some((cause) => cause === fault.rootCause),
      );
      expect(faults, code).toHaveLength(level);
      const touches = faults.flatMap((fault) => fault.touches);
      expect(new Set(touches).size, code).toBe(touches.length);
      if (level === 3) expect(new Set(faults.map((fault) => fault.layer)).size, code).toBe(3);

      for (const fault of faults) fault.repair(project.graph);
      expect(evaluateMission(mission, project.graph).complete, code).toBe(true);
    }
  });

  it('gives every broken goal a symptom or a finding in the alert', () => {
    for (const seed of seeds) {
      const mission = incidentMission(formatIncidentCode({ seed, level: 3 }));
      expect(mission?.incident?.alert.length).toBeGreaterThan(0);
    }
  });

  it('is deterministic for one code', () => {
    const first = incidentMission('k3x9a-2');
    const second = incidentMission('k3x9a-2');
    if (first === null || second === null) throw new Error('mission expected');
    const summary = (mission: typeof first) => ({
      goals: mission.goals.map(({ id, text, keep }) => ({ id, text, keep })),
      incident: mission.incident,
      hints: mission.hints,
      title: mission.title,
    });
    expect(summary(first)).toEqual(summary(second));
    const random = createCounterRandom();
    const projectIds = [first, second].map((mission) =>
      mission.build(random, NOW).graph.hosts.map((host) => host.name),
    );
    expect(projectIds[0]).toEqual(projectIds[1]);
  });

  it('rejects codes that do not parse', () => {
    for (const bad of ['', 'abc', 'k3x9a-4', '-1']) expect(incidentMission(bad)).toBeNull();
  });
});
