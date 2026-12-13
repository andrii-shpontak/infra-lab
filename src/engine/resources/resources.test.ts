import { describe, expect, it } from 'vitest';
import { app, database, deploy, first, graphWithHosts, K8sLab, proxy, pub } from '../testing';
import { trace } from '../reachability/trace';
import type { AppNode, DatabaseNode, Host, InfraGraph, InfraNode } from '../model/types';
import { hostDisk, UPTIME_DAYS } from './disk';
import { hostMemory, OS_RESERVED_MB } from './memory';
import { containerState, downReplicas } from './state';

interface Stack {
  graph: InfraGraph;
  host: Host;
  caddy: InfraNode;
  api: AppNode;
  postgres: DatabaseNode;
}

/** caddy → api → postgres on one server of the given memory and disk. */
function stack(memoryMb: number, diskGb = 40): Stack {
  const { graph, hosts } = graphWithHosts('hetzner');
  const host = first(hosts);
  host.size.memoryMb = memoryMb;
  host.diskGb = diskGb;
  const api = app('api');
  const postgres = database('postgres');
  const caddy = proxy('caddy', [{ target: api }]);
  deploy(graph, caddy, host, [pub(80), pub(443)]);
  deploy(graph, api, host);
  deploy(graph, postgres, host);
  return { graph, host, caddy, api, postgres };
}

describe('memory', () => {
  it('lets a default project run: nothing is over a limit or the server', () => {
    const { graph, api, postgres, caddy } = stack(4096);
    for (const node of [api, postgres, caddy]) {
      expect(containerState(graph, node)).toEqual({ status: 'running' });
    }
  });

  it('kills an app whose peak is above its limit with exit 137 and OOMKilled', () => {
    const { graph, api, postgres, host } = stack(1024);
    api.resources.memoryMb = 256;
    api.performance.peakMemoryMb = 600;
    const state = containerState(graph, api);
    expect(state).toMatchObject({
      status: 'restarting',
      exitCode: 137,
      reason: 'oom-limit',
      title: 'api keeps restarting: OOMKilled (exit code 137)',
    });
    expect(containerState(graph, postgres).status).toBe('running');
    const [container] = hostMemory(graph, host).containers.filter((c) => c.node === api);
    expect(container).toMatchObject({ killedBy: 'oom-limit', limitMb: 256, usageMb: 256 });
  });

  it('does not count a cgroup-killed container against the server', () => {
    const { graph, host, api } = stack(1024);
    api.resources.memoryMb = 256;
    api.performance.peakMemoryMb = 600;
    // 300 system + 200 postgres + 40 caddy: the dead api holds nothing.
    expect(hostMemory(graph, host).usedMb).toBe(OS_RESERVED_MB + 200 + 40);
  });

  it('lets the kernel kill the biggest container when the sum passes the server memory', () => {
    const { graph, host, api, postgres } = stack(1024);
    api.resources.memoryMb = 700;
    api.performance.peakMemoryMb = 600;
    // 300 + 600 + 200 + 40 = 1140 > 1024
    expect(containerState(graph, api)).toMatchObject({ status: 'restarting', reason: 'oom-host' });
    expect(containerState(graph, postgres).status).toBe('running');
    expect(hostMemory(graph, host).usedMb).toBeLessThanOrEqual(1024);
  });

  it('breaks a tie between equally big containers by name', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    const host = first(hosts);
    host.size.memoryMb = 800;
    const a = app('a');
    const b = app('b');
    for (const node of [a, b]) {
      node.performance.peakMemoryMb = 300;
      deploy(graph, node, host);
    }
    // 300 + 300 + 300 = 900 > 800: one of the two has to go, and `a` sorts first.
    expect(containerState(graph, a).status).toBe('restarting');
    expect(containerState(graph, b).status).toBe('running');
  });

  it('keeps an app up while some replicas survive', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    const host = first(hosts);
    host.size.memoryMb = 1000;
    const api = app('api');
    api.replicas = 3;
    api.performance.peakMemoryMb = 300;
    deploy(graph, api, host);
    // 300 + 3 × 300 = 1200 > 1000: the kernel kills one replica, two remain.
    expect(containerState(graph, api).status).toBe('running');
    expect(downReplicas(graph, api)).toBe(1);
  });

  it('puts a Kubernetes pod over its limit into OOMKilled and nothing else', () => {
    const lab = new K8sLab();
    const api = lab.place(app('api'));
    api.performance.peakMemoryMb = api.resources.memoryMb + 1;
    expect(containerState(lab.graph, api)).toMatchObject({ status: 'restarting', exitCode: 137 });
    api.performance.peakMemoryMb = api.resources.memoryMb;
    expect(containerState(lab.graph, api).status).toBe('running');
  });
});

describe('disk', () => {
  it('adds system, images, data and logs of a default server', () => {
    const { graph, host } = stack(4096);
    const disk = hostDisk(graph, host);
    const byCategory = (category: string): number =>
      disk.breakdown.filter((item) => item.category === category).reduce((s, i) => s + i.gb, 0);
    expect(byCategory('system')).toBe(5);
    expect(byCategory('images')).toBeCloseTo(0.05 + 0.4 + 0.45, 5);
    expect(byCategory('volumes')).toBe(10);
    // app 20 MB/day and the two quiet services at 5 MB/day, for 90 days.
    expect(byCategory('logs')).toBeCloseTo(((20 + 5 + 5) * UPTIME_DAYS) / 1024, 5);
    expect(disk.full).toBe(false);
    expect(disk.almostFull).toBe(false);
  });

  it('bounds the log of an app with rotation', () => {
    const { graph, host, api } = stack(4096);
    api.performance.logMbPerDay = 400;
    const before = hostDisk(graph, host).breakdown.find((i) => i.label === 'api logs');
    expect(before?.gb).toBeCloseTo((400 * 90) / 1024, 5);
    api.logging = { maxSizeMb: 10, maxFiles: 3 };
    const after = hostDisk(graph, host).breakdown.find((i) => i.label === 'api logs');
    expect(after?.gb).toBeCloseTo(30 / 1024, 5);
    api.performance.logMbPerDay = 0.01;
    const quiet = hostDisk(graph, host).breakdown.find((i) => i.label === 'api logs');
    expect(quiet?.gb).toBeCloseTo((0.01 * 90) / 1024, 8);
  });

  it('counts local backups per dump, and only a few staged dumps for object storage', () => {
    const { graph, host, postgres } = stack(4096);
    postgres.volume = { sizeGb: 5 };
    postgres.backup = { schedule: 'hourly', destination: 'host-directory', retentionDays: 7 };
    const backups = (): number =>
      hostDisk(graph, host)
        .breakdown.filter((i) => i.category === 'backups')
        .reduce((s, i) => s + i.gb, 0);
    expect(backups()).toBeCloseTo(168, 5);
    postgres.backup = { schedule: 'daily', destination: 'named-volume', retentionDays: 7 };
    expect(backups()).toBeCloseTo(7, 5);
    postgres.backup = { schedule: 'daily', destination: 'object-storage', retentionDays: 7 };
    expect(backups()).toBeCloseTo(2, 5);
    postgres.backup = { schedule: 'hourly', destination: 'object-storage', retentionDays: 7 };
    expect(backups()).toBeCloseTo(8, 5);
  });

  it('is full at 100% and almost full from 85%', () => {
    const { graph, host, api } = stack(4096);
    api.performance.logMbPerDay = 400;
    host.diskGb = 40;
    expect(hostDisk(graph, host)).toMatchObject({ full: true, almostFull: true });
    host.diskGb = 45;
    // About 36 + 5 + 1 + 10 GB wanted.
    expect(hostDisk(graph, host)).toMatchObject({ full: true });
    host.diskGb = 52;
    expect(hostDisk(graph, host)).toMatchObject({ full: false, almostFull: true });
    host.diskGb = 80;
    expect(hostDisk(graph, host)).toMatchObject({ full: false, almostFull: false });
  });
});

describe('container state on a full disk', () => {
  it('crashes the database with exit 1 and the engine ENOSPC line, apps keep running', () => {
    const { graph, api, postgres, caddy } = stack(4096, 40);
    api.performance.logMbPerDay = 400;
    expect(containerState(graph, postgres)).toMatchObject({
      status: 'restarting',
      exitCode: 1,
      reason: 'disk-full',
      title: 'postgres keeps restarting: No space left on device',
    });
    const state = containerState(graph, postgres);
    expect(state.status === 'restarting' && state.logLines[0]).toMatch(
      /^PANIC: {2}could not write to file "pg_wal\/xlogtemp\.\d+": No space left on device$/,
    );
    expect(containerState(graph, api).status).toBe('running');
    expect(containerState(graph, caddy).status).toBe('running');
  });

  it("uses each engine's own error line", () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    const host = first(hosts);
    host.diskGb = 5;
    const lines = (['mysql', 'redis', 'mongo'] as const).map((engine) => {
      const db = database(engine, engine);
      deploy(graph, db, host);
      const state = containerState(graph, db);
      return state.status === 'restarting' ? state.logLines : [];
    });
    expect(lines[0]?.join('\n')).toContain('Disk is full writing');
    expect(lines[0]?.at(-1)).toContain('aborting the server');
    expect(lines[1]?.[0]).toContain('Error writing to the AOF file: No space left on device');
    expect(lines[1]?.at(-1)).toContain('Exiting');
    expect(lines[2]?.[0]).toContain('No space left on device');
    expect(lines[2]?.at(-1)).toContain('aborting');
  });
});

describe('trace', () => {
  it('blocks at the container with a refused symptom', () => {
    const { graph, api, host } = stack(1024);
    api.resources.memoryMb = 256;
    api.performance.peakMemoryMb = 600;
    const result = trace(graph, {
      source: { kind: 'internet' },
      target: `http://${host.publicIp ?? ''}`,
    });
    // The proxy answers 502 because its upstream refuses the connection.
    expect(result.outcome.kind).toBe('blocked');
    const hop = result.hops.at(-1);
    expect(hop).toMatchObject({
      layer: 'container',
      status: 'fail',
      title: 'api keeps restarting: OOMKilled (exit code 137)',
    });
  });

  it('reports a database that cannot start when the app dials it', () => {
    const { graph, api, postgres } = stack(4096, 40);
    api.performance.logMbPerDay = 400;
    const result = trace(graph, {
      source: { kind: 'service', nodeId: api.id },
      target: `${postgres.name}:5432`,
    });
    expect(result.outcome.kind).toBe('blocked');
    expect(result.hops.at(-1)?.title).toBe('postgres keeps restarting: No space left on device');
  });
});
