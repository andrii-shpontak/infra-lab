import { describe, expect, it } from 'vitest';
import { connect } from '../graph/operations';
import { kubernetesAddresses } from '../graph/kubernetes';
import type { AppNode, DatabaseNode } from '../model/types';
import { app, database, K8sLab, proxy } from '../testing';
import { createSimulation, runScenario, stepSimulation } from './index';
import { scenario } from './testing';
import type { ScenarioResult } from './types';

const text = (result: ScenarioResult): string =>
  result.events.map((event) => event.text).join('\n');

interface ClusterStack {
  lab: K8sLab;
  api: AppNode;
  postgres: DatabaseNode;
  entry: string;
}

/** Ingress → api (3 replicas, 0.5 CPU each, with a probe) → postgres on a two-node cluster of 2 CPU nodes. */
function clusterStack(options: { replicas?: number; cpu?: number } = {}): ClusterStack {
  const lab = new K8sLab({ ingressController: 'ingress-nginx' });
  const api = lab.place(app('api'));
  api.replicas = options.replicas ?? 3;
  api.resources = { cpu: options.cpu ?? 0.5, memoryMb: 512 };
  api.healthcheck = { path: '/health', intervalSec: 5 };
  const postgres = lab.place(database('postgres'));
  lab.place(proxy('ing', [{ host: 'app.example.com', target: api }], 'ingress'));
  lab.dns('app', lab.cluster.publicIp ?? '');
  const result = connect(lab.graph, api.id, postgres.id, lab.random);
  if (!result.ok) throw new Error(result.reason);
  return { lab, api, postgres, entry: 'https://app.example.com/' };
}

const killNode = (index: number) => ({
  kind: 'kill-node' as const,
  hostId: '',
  nodeIndex: index,
});

describe('pods on a cluster', () => {
  it('follows the Ingress path and spreads the pods over the nodes', () => {
    const { lab, entry } = clusterStack();
    const sim = createSimulation(lab.graph, scenario(entry).config);
    expect(sim.path).toEqual(['internet', 'ing', 'api ×3', 'postgres']);
    expect(sim.blockedBy).toBeNull();
    const result = runScenario(lab.graph, scenario(entry, { durationSec: 5 }));
    expect(result.samples.at(-1)?.services[0]?.healthy).toBe(3);
  });

  it('puts replicas on different nodes', () => {
    const { lab, entry } = clusterStack({ replicas: 2 });
    const nodes = kubernetesAddresses(lab.graph).nodes.get(lab.cluster.id) ?? [];
    expect(nodes).toHaveLength(2);
    // Killing one node leaves exactly one of the two replicas serving.
    const kill = { ...killNode(0), hostId: lab.cluster.id };
    const result = runScenario(
      lab.graph,
      scenario(entry, { durationSec: 10, commands: [{ atSec: 2, command: kill }] }),
    );
    expect(result.samples.at(-1)?.services[0]?.healthy).toBe(1);
  });

  it('is blocked when the Ingress has no controller', () => {
    const { lab, entry } = clusterStack();
    lab.settings.ingressController = null;
    const sim = createSimulation(lab.graph, scenario(entry).config);
    expect(sim.blockedBy).toContain('no ingress controller');
  });
});

describe('kill-node', () => {
  it('recreates the pods on another node after about 30 s when it has room', () => {
    const { lab, entry } = clusterStack({ replicas: 2 });
    const kill = { ...killNode(0), hostId: lab.cluster.id };
    const result = runScenario(
      lab.graph,
      scenario(entry, { durationSec: 70, commands: [{ atSec: 10, command: kill }] }),
    );
    const healthy = (second: number): number | undefined =>
      result.samples[second]?.services[0]?.healthy;
    expect(healthy(9)).toBe(2);
    expect(healthy(20)).toBe(1);
    expect(healthy(35)).toBe(1);
    expect(healthy(65)).toBe(2);
    const events = text(result);
    expect(events).toContain('went down');
    expect(events).toContain('about 30 s');
    expect(events).toContain('the ReplicaSet creates a replacement');
    expect(events).toContain('is scheduled on');
    const scheduled = result.events.find((event) => event.text.includes('is scheduled on'));
    expect(scheduled?.t).toBeGreaterThanOrEqual(40);
    expect(scheduled?.t).toBeLessThan(42);
  });

  it('leaves pods Pending when the surviving nodes have no CPU left', () => {
    const { lab, entry } = clusterStack({ replicas: 4, cpu: 1 });
    const kill = { ...killNode(0), hostId: lab.cluster.id };
    const result = runScenario(
      lab.graph,
      scenario(entry, { durationSec: 90, commands: [{ atSec: 10, command: kill }] }),
    );
    expect(text(result)).toContain('Pending');
    expect(text(result)).toContain('Insufficient cpu');
    expect(result.samples.at(-1)?.services[0]?.healthy).toBeLessThan(4);
  });

  it('routes around the dead pods: the Service lists only Ready ones, so a healthy replica serves everything', () => {
    const { lab, entry } = clusterStack({ replicas: 2 });
    const kill = { ...killNode(1), hostId: lab.cluster.id };
    const result = runScenario(
      lab.graph,
      scenario(entry, { rps: 20, durationSec: 30, commands: [{ atSec: 5, command: kill }] }),
    );
    const window = result.window(8, 30);
    expect(window.errorRate).toBeLessThan(0.05);
  });

  it('takes the database down with its node and says whether the data survived', () => {
    const { lab, entry, postgres } = clusterStack({ replicas: 2 });
    postgres.volume = null;
    const nodeOfDatabase = 0;
    const kill = { ...killNode(nodeOfDatabase), hostId: lab.cluster.id };
    const result = runScenario(
      lab.graph,
      scenario(entry, { durationSec: 100, commands: [{ atSec: 5, command: kill }] }),
    );
    expect(result.window(10, 30).errorRate).toBeGreaterThan(0.5);
    expect(text(result)).toContain('its data is gone');
    expect(result.window(80, 100).errorRate).toBeLessThan(0.1);
  });

  it('restore-node cancels the eviction when the node returns in time', () => {
    const { lab, entry } = clusterStack({ replicas: 2 });
    const hostId = lab.cluster.id;
    const sim = createSimulation(lab.graph, scenario(entry).config);
    stepSimulation(sim, 5000, [{ kind: 'kill-node', hostId, nodeIndex: 0 }]);
    stepSimulation(sim, 10_000, [{ kind: 'restore-node', hostId, nodeIndex: 0 }]);
    stepSimulation(sim, 40_000);
    const events = sim.events.map((event) => event.text).join('\n');
    expect(events).toContain('is back');
    expect(events).not.toContain('creates a replacement');
    expect(sim.samples.at(-1)?.services[0]?.healthy).toBe(2);
  });

  it('says so when the node does not exist', () => {
    const { lab, entry } = clusterStack();
    const sim = createSimulation(lab.graph, scenario(entry).config);
    stepSimulation(sim, 1000, [{ kind: 'kill-node', hostId: lab.cluster.id, nodeIndex: 9 }]);
    expect(sim.events.at(-1)?.text).toContain('not part of the simulation');
  });
});

describe('HPA', () => {
  it('scales for real with metrics-server and a CPU request, without the compose disclaimer', () => {
    const { lab, api, entry } = clusterStack({ replicas: 1 });
    lab.settings.metricsServer = true;
    api.autoscaling = { min: 1, max: 4, targetCpuPercent: 60 };
    const result = runScenario(lab.graph, scenario(entry, { rps: 40, durationSec: 120 }));
    expect(result.samples.at(-1)?.services[0]?.instances).toBeGreaterThan(1);
    expect(text(result)).toContain('HPA api');
    expect(text(result)).not.toContain("compose doesn't autoscale");
  });

  it('does nothing without metrics-server and says why once', () => {
    const { lab, api, entry } = clusterStack({ replicas: 1 });
    lab.settings.metricsServer = false;
    api.autoscaling = { min: 1, max: 4, targetCpuPercent: 60 };
    const result = runScenario(lab.graph, scenario(entry, { rps: 40, durationSec: 120 }));
    expect(result.samples.at(-1)?.services[0]?.instances).toBe(1);
    const notices = result.events.filter((event) => event.text.includes('metrics-server'));
    expect(notices).toHaveLength(1);
    expect(notices[0]?.text).toContain('<unknown>');
  });

  it('does nothing without a CPU request', () => {
    const { lab, api, entry } = clusterStack({ replicas: 1 });
    lab.settings.metricsServer = true;
    api.autoscaling = { min: 1, max: 4, targetCpuPercent: 60 };
    api.resources = { cpu: 0, memoryMb: 512 };
    const result = runScenario(lab.graph, scenario(entry, { rps: 40, durationSec: 60 }));
    expect(text(result)).toContain('no CPU request');
  });
});
