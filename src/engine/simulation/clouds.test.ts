import { describe, expect, it } from 'vitest';
import { createDnsZone } from '../graph/factories';
import type { InfraGraph } from '../model/types';
import { app, AwsLab, deploy, pub } from '../testing';
import { createSimulation, runScenario } from './index';
import { scenario, singleServerStack } from './testing';
import type { ScenarioResult } from './types';

const originRps = (result: ScenarioResult, from: number, to: number): number => {
  const seconds = result.samples.filter((sample) => sample.t >= from && sample.t < to);
  const served = seconds.reduce(
    (sum, sample) => sum + sample.services.reduce((acc, service) => acc + service.rps, 0),
    0,
  );
  return served / seconds.length;
};

/** The single-server stack behind a proxied Cloudflare name that caches /static at the given ratio. */
function cached(hitRatioPercent: number | null): { graph: InfraGraph; entry: string } {
  const { graph, host, caddy } = singleServerStack(3);
  caddy.tls = 'off';
  const zone = createDnsZone('cloudflare', graph, { id: () => 'zone', secret: () => '' });
  if (zone.cloudflare === null) throw new Error('settings expected');
  zone.cloudflare.sslMode = 'flexible';
  if (hitRatioPercent !== null) {
    zone.cloudflare.cacheRules.push({
      id: 'c',
      pathPrefix: '/static',
      edgeTtlSec: 3600,
      hitRatioPercent,
    });
  }
  zone.records.push({
    id: 'r',
    name: 'www',
    type: 'A',
    value: host.publicIp ?? '',
    ttl: 1,
    proxied: true,
  });
  graph.dnsZones.push(zone);
  return { graph, entry: 'https://www.example.com/static/app.js' };
}

describe('Cloudflare cache in the simulation', () => {
  it('lets only the missed share reach the origin, and answers the rest from the edge', () => {
    // Below the stack's capacity (3 replicas ≈ 75 rps), so the baseline is not already capped.
    const rps = 50;
    const without = cached(null);
    const baseline = runScenario(without.graph, scenario(without.entry, { rps, durationSec: 30 }));
    const withCache = cached(80);
    const result = runScenario(
      withCache.graph,
      scenario(withCache.entry, { rps, durationSec: 30 }),
    );
    const before = originRps(baseline, 10, 30);
    const after = originRps(result, 10, 30);
    expect(before).toBeGreaterThan(45);
    expect(after).toBeGreaterThan(before * 0.15);
    expect(after).toBeLessThan(before * 0.25);
    expect(result.window(10, 30).errorRate).toBe(0);
    expect(result.window(10, 30).p95).toBeLessThan(baseline.window(10, 30).p95);
  });

  it('keeps answering the cached share while the origin is down', () => {
    const { graph, entry } = cached(75);
    const [host] = graph.hosts;
    if (host === undefined) throw new Error('host expected');
    const result = runScenario(graph, {
      ...scenario(entry, { rps: 100, durationSec: 40 }),
      commands: [{ atSec: 10, command: { kind: 'kill-host', hostId: host.id } }],
    });
    const outage = result.window(20, 40);
    expect(outage.errorRate).toBeGreaterThan(0.2);
    expect(outage.errorRate).toBeLessThan(0.3);
  });

  it('says so in the timeline and ignores paths without a cache rule', () => {
    const { graph } = cached(80);
    const hit = createSimulation(graph, scenario('https://www.example.com/static/app.js').config);
    expect(hit.events.map((event) => event.text).join('\n')).toContain('answers about 80%');
    const miss = createSimulation(graph, scenario('https://www.example.com/api').config);
    expect(miss.events.map((event) => event.text).join('\n')).not.toContain('cache');
  });
});

describe('ALB in the simulation', () => {
  function albStack(): { lab: AwsLab; entry: string } {
    const lab = new AwsLab();
    const targets = ['app-1', 'app-2'].map((name, index) => {
      const host = lab.ec2(name, index === 0 ? 'private-a' : 'private-b', { publicIp: false });
      const api = app(index === 0 ? 'api' : 'api-2');
      deploy(lab.graph, api, host, [pub(3000)]);
      host.cloudFirewall.inbound = [
        {
          id: 'r',
          ports: { from: 3000, to: 3000 },
          protocol: 'tcp',
          source: 'sg:alb',
          description: '',
        },
      ];
      return host;
    });
    const alb = lab.alb(targets[0] ?? lab.ec2('x', 'private-a'));
    const listener = alb.listeners[0];
    if (listener === undefined) throw new Error('listener expected');
    listener.targets = targets.map((host) => ({ hostId: host.id, port: 3000 }));
    lab.cname(alb);
    return { lab, entry: 'https://app.example.com/' };
  }

  it('spreads the requests over every target of the listener and names the ALB in the path', () => {
    const { lab, entry } = albStack();
    const sim = createSimulation(lab.graph, scenario(entry).config);
    expect(sim.path).toEqual(['internet', 'alb', 'api + api-2']);
    const result = runScenario(lab.graph, scenario(entry, { rps: 60, durationSec: 20 }));
    const last = result.samples.at(-1);
    const shares = last?.services.map((service) => service.rps) ?? [];
    expect(shares).toHaveLength(2);
    for (const share of shares) expect(share).toBeGreaterThan(20);
    expect(result.window(10, 21).errorRate).toBe(0);
  });

  it('takes a target that fails its health check out of the pool and says why', () => {
    const { lab, entry } = albStack();
    const second = lab.graph.hosts.find((host) => host.name === 'app-2');
    if (second === undefined) throw new Error('host expected');
    second.cloudFirewall.inbound = [];
    const sim = createSimulation(lab.graph, scenario(entry).config);
    expect(sim.path).toEqual(['internet', 'alb', 'api']);
    expect(sim.events.map((event) => event.text).join('\n')).toContain(
      'alb keeps app-2 out of rotation',
    );
  });

  it('fails open when no target is healthy: requests still go to the targets and fail there', () => {
    const { lab, entry } = albStack();
    for (const host of lab.graph.hosts) if (host.kind === 'server') host.cloudFirewall.inbound = [];
    const sim = createSimulation(lab.graph, scenario(entry).config);
    expect(sim.blockedBy).toContain('Security group on app-1 blocks 3000/t');
    expect(sim.blockedBy).not.toContain('No healthy target');
  });
});
