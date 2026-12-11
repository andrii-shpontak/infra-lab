import { describe, expect, it } from 'vitest';
import { clusterOf } from '../../engine/graph/kubernetes';
import { placeService } from '../../engine/graph/topology';
import type { Host, LabProject } from '../../engine/model/types';
import { addIngress } from './builders';
import { kubernetes } from './kubernetes';
import { buildMission, doneGoals, learnerRandom, need, progressOf, service } from './testing';

const cluster = (project: LabProject): Host =>
  need(
    project.graph.hosts.find((host) => host.kind === 'kubernetes-cluster'),
    'the cluster',
  );

function moveToCluster(project: LabProject, names: string[]): void {
  for (const name of names) {
    const placed = placeService(project.graph, service(project, name).id, cluster(project).id);
    if (!placed.ok) throw new Error(placed.reason);
  }
}

function addIngressToApi(project: LabProject): void {
  const random = learnerRandom();
  const ingress = addIngress(project, random, { x: 0, y: 0 });
  const placed = placeService(project.graph, ingress.id, cluster(project).id);
  if (!placed.ok) throw new Error(placed.reason);
  const api = service(project, 'api');
  ingress.routes.push({
    id: random.id(),
    host: 'app.example.com',
    pathPrefix: '/',
    targetId: api.id,
    targetPort: 3000,
  });
}

function pointDnsAtCluster(project: LabProject): void {
  const [zone] = project.graph.dnsZones;
  need(zone?.records[0], 'app record').value = need(cluster(project).publicIp ?? undefined, 'ip');
}

function solve(project: LabProject): void {
  moveToCluster(project, ['api', 'postgres']);
  const settings = need(cluster(project).kubernetes ?? undefined, 'settings');
  settings.ingressController = 'ingress-nginx';
  settings.metricsServer = true;
  addIngressToApi(project);
  pointDnsAtCluster(project);
  const api = service(project, 'api');
  if (api.kind === 'app') api.autoscaling = { min: 1, max: 4, targetCpuPercent: 70 };
}

describe('mission 14: Move to Kubernetes', () => {
  it('starts with compose on a server and an empty cluster', () => {
    const project = buildMission(kubernetes);
    expect(cluster(project).kubernetes).toMatchObject({
      cni: 'calico',
      ingressController: null,
      metricsServer: false,
    });
    expect(doneGoals(kubernetes, project)).toEqual(['site-up', 'db-works']);
  });

  it('is solved by moving both services, an ingress controller, an Ingress, DNS and an HPA', () => {
    const project = buildMission(kubernetes);
    solve(project);
    const progress = progressOf(kubernetes, project);
    expect(progress.goals.filter((goal) => !goal.done)).toEqual([]);
    expect(progress.complete).toBe(true);
  });

  it('is not solved while the ingress has no controller', () => {
    const project = buildMission(kubernetes);
    solve(project);
    const settings = need(cluster(project).kubernetes ?? undefined, 'settings');
    settings.ingressController = null;
    const goals = progressOf(kubernetes, project).goals;
    expect(goals.find((goal) => goal.id === 'through-ingress')?.done).toBe(false);
    expect(goals.find((goal) => goal.id === 'site-up')?.done).toBe(false);
  });

  it('does not count an autoscaler without metrics-server', () => {
    const project = buildMission(kubernetes);
    solve(project);
    const settings = need(cluster(project).kubernetes ?? undefined, 'settings');
    settings.metricsServer = false;
    expect(
      progressOf(kubernetes, project).goals.find((goal) => goal.id === 'autoscaler')?.detail,
    ).toContain('no metrics-server');
  });

  it('does not count a database exposed through a NodePort', () => {
    const project = buildMission(kubernetes);
    solve(project);
    const postgres = service(project, 'postgres');
    const kube = need(postgres.placement?.kubernetes ?? undefined, 'service type');
    kube.serviceType = 'NodePort';
    const goals = progressOf(kubernetes, project).goals;
    expect(goals.find((goal) => goal.id === 'db-inside')?.detail).toContain('NodePort');
    expect(clusterOf(project.graph, postgres)).not.toBeNull();
  });
});
