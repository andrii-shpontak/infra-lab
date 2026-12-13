import { describe, expect, it } from 'vitest';
import { awsProject, kubernetesProject, proxyProject } from '../generators/testProjects';
import { app, database, deploy, first, graphWithHosts } from '../testing';
import { compareAlternatives, estimateCost, pickPlan } from './estimate';
import { EC2_PLANS, HETZNER_PLANS } from './prices';

const group = (graph: ReturnType<typeof awsProject>['graph'], name: string) => {
  const found = estimateCost(graph).groups.find((g) => g.name === name);
  if (!found) throw new Error(`no group ${name}`);
  return found;
};

describe('pickPlan', () => {
  it('takes the smallest plan with enough vCPU and memory', () => {
    expect(pickPlan(HETZNER_PLANS, { cpu: 2, memoryMb: 4096 }).plan.id).toBe('CX22');
    expect(pickPlan(HETZNER_PLANS, { cpu: 2, memoryMb: 6000 }).plan.id).toBe('CX32');
    expect(pickPlan(HETZNER_PLANS, { cpu: 5, memoryMb: 1024 }).plan.id).toBe('CX42');
  });

  it('multiplies the largest plan when nothing fits', () => {
    const choice = pickPlan(EC2_PLANS, { cpu: 20, memoryMb: 40000 });
    expect(choice).toMatchObject({ count: 3, fits: false });
    expect(choice.plan.id).toBe('t3.2xlarge');
  });
});

describe('estimateCost', () => {
  it('prices a Hetzner server in EUR converted to USD', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    const host = first(hosts);
    deploy(graph, app('api'), host, []);
    const lines = group(graph, host.name).lines;
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ amount: 4.59, currency: 'EUR', usd: 4.96 });
  });

  it('prices home servers at zero', () => {
    const { graph } = graphWithHosts('home');
    expect(estimateCost(graph).totalUsd).toBe(0);
  });

  it('prices the AWS project line by line, with a NAT gateway row', () => {
    const { graph } = awsProject();
    const estimate = estimateCost(graph);
    expect(group(graph, 'app-1').totalUsd).toBe(35.04);
    expect(group(graph, 'alb').totalUsd).toBe(32.85);
    expect(group(graph, 'rds').totalUsd).toBe(53.89);
    const nat = group(graph, 'Network vpc');
    expect(nat.lines.map((l) => l.label)).toContain('NAT gateway');
    expect(nat.totalUsd).toBe(41.61);
    expect(estimate.totalUsd).toBe(163.39);
  });

  it('charges EBS for database volumes on an AWS server', () => {
    const { graph, hosts } = graphWithHosts('aws');
    const host = first(hosts);
    const postgres = database('postgres');
    postgres.volume = { sizeGb: 100 };
    deploy(graph, postgres, host, []);
    const ebs = group(graph, host.name).lines.find((l) => l.label === 'EBS volumes');
    expect(ebs?.usd).toBe(9.52);
  });

  it('prices a k3s cluster by node pools', () => {
    const { graph } = kubernetesProject();
    expect(estimateCost(graph).totalUsd).toBe(9.91);
  });
});

describe('compareAlternatives', () => {
  it('returns three options with a summary and line items', () => {
    const options = compareAlternatives(proxyProject('caddy').graph);
    expect(options.map((o) => o.id)).toEqual(['hetzner-cloudflare', 'aws', 'k3s-hetzner']);
    for (const option of options) {
      expect(option.summary.length).toBeGreaterThan(20);
      expect(option.lines.length).toBeGreaterThan(0);
    }
  });

  it('prices the three options for the AWS project', () => {
    const totals = compareAlternatives(awsProject().graph).map((o) => o.totalUsd);
    expect(totals).toEqual([4.96, 101.34, 14.87]);
  });

  it('sums replicas into the workload', () => {
    const { graph } = graphWithHosts('hetzner');
    const api = app('api');
    api.replicas = 3;
    api.resources = { cpu: 2, memoryMb: 2048 };
    graph.nodes.push(api);
    const [hetzner] = compareAlternatives(graph);
    expect(hetzner?.lines[0]?.detail).toBe('CX42');
  });
});
