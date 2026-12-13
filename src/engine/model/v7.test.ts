import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../counterRandom';
import {
  createEmptyProject,
  createHost,
  createKubernetesCluster,
  createNode,
} from '../graph/factories';
import { migrateProject } from './migrations';
import { parseProject } from './schema';
import type { LabProject } from './types';

function v6Export(): Record<string, unknown> {
  const random = createCounterRandom();
  const project: LabProject = createEmptyProject(
    'Old',
    random,
    new Date('2026-01-01T00:00:00.000Z'),
  );
  const env = project.graph.environments[0]?.id ?? '';
  for (const memoryMb of [512, 128]) {
    const api = createNode({ kind: 'app' }, project.graph, random, env);
    if (api.kind === 'app') api.resources.memoryMb = memoryMb;
    project.graph.nodes.push(api);
  }
  project.graph.nodes.push(
    createNode({ kind: 'database', engine: 'postgres' }, project.graph, random, env),
  );
  project.graph.hosts.push(createKubernetesCluster('k3s', project.graph, random));
  const raw = JSON.parse(JSON.stringify(project)) as Record<string, unknown>;
  raw['schemaVersion'] = 6;
  const graph = raw['graph'] as {
    nodes: Record<string, unknown>[];
    hosts: Record<string, unknown>[];
  };
  for (const node of graph.nodes) {
    delete node['logging'];
    delete node['backup'];
    const performance = node['performance'] as Record<string, unknown>;
    delete performance['peakMemoryMb'];
    delete performance['logMbPerDay'];
  }
  for (const host of graph.hosts) {
    delete host['diskGb'];
    delete (host['kubernetes'] as Record<string, unknown>)['certManager'];
  }
  return raw;
}

describe('schema v7 migration', () => {
  it('adds memory, log, disk, backup and cert-manager defaults to a v6 project', () => {
    const result = parseProject(v6Export());
    if (!result.ok) throw new Error(result.error);
    const apps = result.project.graph.nodes.flatMap((node) => (node.kind === 'app' ? [node] : []));
    expect(result.project.schemaVersion).toBe(7);
    expect(apps.map((app) => app.performance.peakMemoryMb)).toEqual([256, 64]);
    for (const app of apps) {
      expect(app.performance.logMbPerDay).toBe(20);
      expect(app.logging).toBeNull();
    }
    for (const node of result.project.graph.nodes) {
      if (node.kind === 'database') expect(node.backup).toBeNull();
    }
    const [cluster] = result.project.graph.hosts;
    expect(cluster?.diskGb).toBe(40);
    expect(cluster?.kubernetes?.certManager).toBe(true);
  });

  it('does not mutate its input', () => {
    const input = v6Export();
    const before = JSON.stringify(input);
    migrateProject(input);
    expect(JSON.stringify(input)).toBe(before);
  });
});

describe('schema v7 defaults for new things', () => {
  it('gives a new app 256 MB peak, 20 MB of logs a day and no rotation', () => {
    const random = createCounterRandom();
    const project = createEmptyProject('New', random, new Date('2026-01-01T00:00:00.000Z'));
    const env = project.graph.environments[0]?.id ?? '';
    const api = createNode({ kind: 'app' }, project.graph, random, env);
    expect(api).toMatchObject({
      logging: null,
      performance: { peakMemoryMb: 256, logMbPerDay: 20 },
    });
    expect(
      createNode({ kind: 'database', engine: 'redis' }, project.graph, random, env),
    ).toMatchObject({
      backup: null,
    });
  });

  it('gives a new server 40 GB and a new cluster no cert-manager', () => {
    const random = createCounterRandom();
    const project = createEmptyProject('New', random, new Date('2026-01-01T00:00:00.000Z'));
    expect(createHost('hetzner', project.graph, random).diskGb).toBe(40);
    expect(createKubernetesCluster('k3s', project.graph, random).kubernetes?.certManager).toBe(
      false,
    );
  });

  it('rejects an out-of-range backup or log rotation', () => {
    const random = createCounterRandom();
    const project = createEmptyProject('Bad', random, new Date('2026-01-01T00:00:00.000Z'));
    const env = project.graph.environments[0]?.id ?? '';
    const db = createNode({ kind: 'database', engine: 'postgres' }, project.graph, random, env);
    if (db.kind !== 'database') throw new Error('database expected');
    db.backup = { schedule: 'daily', destination: 'named-volume', retentionDays: 0 };
    project.graph.nodes.push(db);
    expect(parseProject(project).ok).toBe(false);
  });
});
