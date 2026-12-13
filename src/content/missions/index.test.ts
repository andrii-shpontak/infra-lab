import { describe, expect, it } from 'vitest';
import { AUDIT_RULES } from '../../engine/audit/rules';
import { publicIpOf } from '../../engine/missions/checks';
import { MISSIONS } from './index';
import { buildMission, doneGoals, progressOf } from './testing';

describe('MISSIONS', () => {
  it('are numbered 1 to 20 in order with unique slugs', () => {
    expect(MISSIONS.map((mission) => mission.number)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
    ]);
    expect(new Set(MISSIONS.map((mission) => mission.id)).size).toBe(20);
  });

  it.each(MISSIONS.map((mission) => [mission.id, mission] as const))(
    '%s has complete content',
    (_id, mission) => {
      expect(mission.brief.length).toBeGreaterThanOrEqual(2);
      expect(mission.brief.length).toBeLessThanOrEqual(3);
      expect(mission.hints.length).toBeGreaterThanOrEqual(3);
      expect(mission.hints.length).toBeLessThanOrEqual(4);
      expect(mission.lessons.length).toBeGreaterThanOrEqual(3);
      expect(mission.lessons.length).toBeLessThanOrEqual(5);
      for (const lesson of mission.lessons) expect(lesson.docsUrl).toMatch(/^https:\/\//);
      expect(new Set(mission.goals.map((goal) => goal.id)).size).toBe(mission.goals.length);
      expect(mission.goals.some((goal) => goal.keep)).toBe(true);
      expect(mission.goals.some((goal) => !goal.keep)).toBe(true);
    },
  );

  it.each(MISSIONS.map((mission) => [mission.id, mission] as const))(
    '%s starts with every keep goal done and no regular goal done',
    (_id, mission) => {
      const project = buildMission(mission);
      expect(project.name).toBe(`Mission ${String(mission.number)}: ${mission.title}`);
      expect(project.graph.environments).toHaveLength(1);
      const keep = mission.goals.filter((goal) => goal.keep).map((goal) => goal.id);
      expect(doneGoals(mission, project)).toEqual(keep);
      expect(progressOf(mission, project).complete).toBe(false);
      for (const goal of progressOf(mission, project).goals) {
        expect(goal.detail === null).toBe(goal.done);
      }
    },
  );

  it.each(MISSIONS.map((mission) => [mission.id, mission] as const))(
    '%s names the real server addresses in its text',
    (_id, mission) => {
      const { graph } = buildMission(mission);
      const text = [...mission.brief, ...mission.hints, ...mission.goals.map((g) => g.text)].join(
        '\n',
      );
      const addresses = text.match(/203\.0\.113\.\d+/g) ?? [];
      const real = graph.hosts.map((host) => host.publicIp);
      for (const address of addresses) expect(real).toContain(address);
      const first = publicIpOf(graph, 'web-1') ?? publicIpOf(graph, 'app-1');
      if (first !== null) expect(first).toBe('203.0.113.2');
    },
  );

  it('only names audit rules that exist', () => {
    const known = AUDIT_RULES.map((rule) => rule.id);
    for (const id of [
      'database-exposed',
      'docker-bypasses-ufw',
      'shared-secret',
      'cross-environment-connection',
      'environments-share-network',
      'port-conflict',
      'route-not-reachable',
      'cloudflare-flexible',
      'rds-public',
      'acme-cannot-validate',
    ]) {
      expect(known).toContain(id);
    }
  });
});
