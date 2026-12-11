import { describe, expect, it } from 'vitest';
import { createNetworkPolicy, createNetworkPolicyRule } from '../../engine/graph/factories';
import type { Host, LabProject } from '../../engine/model/types';
import { networkPolicy } from './networkPolicy';
import { buildMission, doneGoals, learnerRandom, need, progressOf } from './testing';

const cluster = (project: LabProject): Host =>
  need(
    project.graph.hosts.find((host) => host.kind === 'kubernetes-cluster'),
    'the cluster',
  );

const production = (project: LabProject): string =>
  need(project.graph.environments[0], 'production').id;

function allow(
  project: LabProject,
  serviceName: string,
  rule: { from?: string[]; ingress?: boolean; ports: number[] },
): void {
  const random = learnerRandom();
  const policy = createNetworkPolicy(production(project), serviceName, random);
  policy.ingress.push({
    ...createNetworkPolicyRule(random),
    fromServices: rule.from ?? [],
    fromIngress: rule.ingress ?? false,
    ports: rule.ports,
  });
  project.graph.networkPolicies.push(policy);
}

function solve(project: LabProject, cni: 'calico' | 'flannel' = 'calico'): void {
  const random = learnerRandom();
  project.graph.networkPolicies.push(createNetworkPolicy(production(project), null, random));
  allow(project, 'postgres', { from: ['api', 'worker'], ports: [5432] });
  allow(project, 'web', { ingress: true, ports: [3000] });
  allow(project, 'api', { ingress: true, ports: [3000] });
  allow(project, 'api', { from: ['web'], ports: [3000] });
  const settings = need(cluster(project).kubernetes ?? undefined, 'settings');
  settings.cni = cni;
}

describe('mission 15: Default deny', () => {
  it('starts open on flannel, where web reaches the database', () => {
    const project = buildMission(networkPolicy);
    expect(cluster(project).kubernetes?.cni).toBe('flannel');
    expect(doneGoals(networkPolicy, project)).toEqual([
      'api-db',
      'worker-db',
      'web-api',
      'ingress-web',
      'ingress-api',
    ]);
    const goals = progressOf(networkPolicy, project).goals;
    expect(goals.find((goal) => goal.id === 'web-blocked')?.detail).toContain('postgres');
  });

  it('is solved by default deny, narrow allow policies and a CNI that enforces them', () => {
    const project = buildMission(networkPolicy);
    solve(project);
    const progress = progressOf(networkPolicy, project);
    expect(progress.goals.filter((goal) => !goal.done)).toEqual([]);
    expect(progress.complete).toBe(true);
  });

  it('is not solved on flannel: the policies exist but nothing enforces them', () => {
    const project = buildMission(networkPolicy);
    solve(project, 'flannel');
    const goals = progressOf(networkPolicy, project).goals;
    expect(goals.find((goal) => goal.id === 'default-deny')?.done).toBe(true);
    expect(goals.find((goal) => goal.id === 'cni')?.done).toBe(false);
    expect(goals.find((goal) => goal.id === 'web-blocked')?.done).toBe(false);
  });

  it('breaks the keep goals when default deny has no allow rules', () => {
    const project = buildMission(networkPolicy);
    project.graph.networkPolicies.push(
      createNetworkPolicy(production(project), null, learnerRandom()),
    );
    need(cluster(project).kubernetes ?? undefined, 'settings').cni = 'cilium';
    const done = doneGoals(networkPolicy, project);
    expect(done).not.toContain('api-db');
    expect(done).not.toContain('web-api');
    expect(done).not.toContain('ingress-web');
    expect(done).toContain('web-blocked');
  });
});
