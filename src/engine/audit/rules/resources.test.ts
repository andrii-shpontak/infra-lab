import { describe, expect, it } from 'vitest';
import { app, database, deploy, findingsOf, first, graphWithHosts } from '../../testing';
import { containerOom } from './container-oom';
import { diskAlmostFull, diskFull } from './disk-full';

function server(memoryMb: number, diskGb: number) {
  const { graph, hosts } = graphWithHosts('hetzner');
  const host = first(hosts);
  host.size.memoryMb = memoryMb;
  host.diskGb = diskGb;
  return { graph, host };
}

describe('container-oom', () => {
  it('flags an app over its limit, once per service, with the exit code', () => {
    const { graph, host } = server(1024, 40);
    const api = app('api');
    api.replicas = 2;
    api.resources.memoryMb = 256;
    api.performance.peakMemoryMb = 600;
    deploy(graph, api, host);
    const findings = findingsOf(containerOom, graph);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      ruleId: 'container-oom',
      severity: 'error',
      message: 'api keeps restarting: OOMKilled (exit code 137)',
      at: [{ type: 'service', id: api.id }],
    });
    expect(findings[0]?.fix).toContain('600');
  });

  it('names the server when the kernel killed it', () => {
    const { graph, host } = server(1024, 40);
    const api = app('api');
    api.resources.memoryMb = 700;
    api.performance.peakMemoryMb = 700;
    deploy(graph, api, host);
    deploy(graph, database('postgres'), host);
    const [finding] = findingsOf(containerOom, graph);
    expect(finding?.fix).toContain(host.name);
  });

  it('reports a service with only some replicas killed', () => {
    const { graph, host } = server(1500, 40);
    const api = app('api');
    api.replicas = 2;
    api.resources.memoryMb = 700;
    api.performance.peakMemoryMb = 700;
    deploy(graph, api, host);
    deploy(graph, database('postgres'), host);
    const [finding] = findingsOf(containerOom, graph);
    expect(finding?.message).toContain('1 of 2 replicas killed');
    expect(finding?.at).toEqual([{ type: 'service', id: api.id }]);
    expect(finding?.fix).toContain(host.name);
  });

  it('is quiet for a healthy server and for a database killed by a full disk', () => {
    const { graph, host } = server(4096, 5);
    deploy(graph, database('postgres'), host);
    expect(findingsOf(containerOom, graph)).toEqual([]);
  });
});

describe('disk-full and disk-almost-full', () => {
  function logHeavy(diskGb: number) {
    const { graph, host } = server(4096, diskGb);
    const api = app('api');
    api.performance.logMbPerDay = 400;
    deploy(graph, api, host);
    deploy(graph, database('postgres'), host);
    return { graph, host };
  }

  it('reports a full disk with the biggest item and the logging advice', () => {
    const { graph, host } = logHeavy(40);
    const [finding] = findingsOf(diskFull, graph);
    expect(finding).toMatchObject({ severity: 'error', at: [{ type: 'host', id: host.id }] });
    expect(finding?.message).toContain('api logs');
    expect(finding?.fix).toContain('Log rotation');
    expect(findingsOf(diskAlmostFull, graph)).toEqual([]);
  });

  it('warns from 85% and not before', () => {
    const { graph } = logHeavy(52);
    expect(findingsOf(diskFull, graph)).toEqual([]);
    const [finding] = findingsOf(diskAlmostFull, graph);
    expect(finding?.severity).toBe('warning');
    expect(findingsOf(diskAlmostFull, logHeavy(200).graph)).toEqual([]);
  });
});
