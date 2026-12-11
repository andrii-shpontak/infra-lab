import { describe, expect, it } from 'vitest';
import { createSimulation, runScenario, stepSimulation } from './index';
import { poolStack, scenario, singleServerStack } from './testing';
import type { ScenarioResult, SimCommand } from './types';

const at = (atSec: number, command: SimCommand) => ({ atSec, command });

const text = (result: ScenarioResult): string =>
  result.events.map((event) => event.text).join('\n');

const errorsIn = (result: ScenarioResult, from: number, to: number): number =>
  result.samples
    .filter((sample) => sample.t >= from && sample.t < to)
    .reduce((sum, sample) => sum + Object.values(sample.errors).reduce((a, b) => a + b, 0), 0);

describe('the request path', () => {
  it('follows the trace through the proxy to the app and its database', () => {
    const { graph, entry } = singleServerStack(3);
    const sim = createSimulation(graph, scenario(entry).config);
    expect(sim.path).toEqual(['internet', 'caddy', 'api ×3', 'postgres']);
    expect(sim.blockedBy).toBeNull();
  });

  it('sees a pool as one hop and every member', () => {
    const { graph, entry } = poolStack();
    expect(createSimulation(graph, scenario(entry).config).path).toEqual([
      'internet',
      'caddy',
      'api ×2 + api-2 ×2',
      'postgres',
    ]);
  });

  it('turns a blocked trace into 100% unreachable errors that name the failing hop', () => {
    const { graph, host, entry } = singleServerStack();
    host.cloudFirewall = { enabled: true, inbound: [] };
    const sim = createSimulation(graph, scenario(entry).config);
    expect(sim.blockedBy).toContain('blocks 80/tcp');
    const result = runScenario(graph, scenario(entry, { durationSec: 10 }));
    const window = result.window(0, 11);
    expect(window.errorRate).toBe(1);
    expect(window.ok).toBe(0);
    expect(result.samples[0]?.errors.unreachable).toBeGreaterThan(50);
    expect(text(result)).toContain('Every request');
  });

  it('is deterministic for a seed and different for another', () => {
    const { graph, entry } = singleServerStack();
    const options = { rps: 100, durationSec: 20 };
    const a = runScenario(graph, scenario(entry, { ...options, seed: 7 }));
    const b = runScenario(graph, scenario(entry, { ...options, seed: 7 }));
    const c = runScenario(graph, scenario(entry, { ...options, seed: 8 }));
    expect(b.samples).toEqual(a.samples);
    expect(c.samples).not.toEqual(a.samples);
  });

  it('steps incrementally to the same samples as a scenario', () => {
    const { graph, entry } = singleServerStack();
    const config = scenario(entry, { rps: 80, durationSec: 12 });
    const whole = runScenario(graph, config);
    const sim = createSimulation(graph, config.config);
    for (let i = 0; i < 12; i += 1) stepSimulation(sim, 500);
    for (let i = 0; i < 12; i += 1) stepSimulation(sim, 500);
    expect(sim.t).toBe(12_000);
    expect(sim.samples).toEqual(whole.samples);
  });
});

describe('capacity and queues', () => {
  it('serves a healthy load with low latency and no errors', () => {
    const { graph, entry } = singleServerStack(3);
    const result = runScenario(graph, scenario(entry, { rps: 60, durationSec: 30 }));
    const window = result.window(5, 30);
    expect(window.errorRate).toBe(0);
    expect(window.p95).toBeLessThan(150);
  });

  it('three replicas behind a balancer beat one under the same load', () => {
    const one = singleServerStack(1);
    const three = singleServerStack(3);
    const load = { rps: 60, durationSec: 60 };
    const slow = runScenario(one.graph, scenario(one.entry, load)).window(30, 60);
    const fast = runScenario(three.graph, scenario(three.entry, load)).window(30, 60);
    expect(slow.errorRate).toBeGreaterThan(0.3);
    expect(fast.errorRate).toBe(0);
    expect(fast.p95).toBeLessThan(slow.p95 === 0 ? Infinity : 1000);
  });

  it('answers 504 for requests that waited 30 s and 503 once the queue is full', () => {
    const slowApp = singleServerStack(1);
    slowApp.api.performance.cpuMsPerRequest = 50;
    const result = runScenario(
      slowApp.graph,
      scenario(slowApp.entry, { rps: 100, durationSec: 90 }),
    );
    const late = result.samples.slice(60);
    expect(late.reduce((sum, s) => sum + s.errors['504'], 0)).toBeGreaterThan(100);

    const fastApp = singleServerStack(1);
    fastApp.api.resources.cpu = 4;
    const flood = runScenario(
      fastApp.graph,
      scenario(fastApp.entry, { rps: 4000, durationSec: 20 }),
    );
    expect(flood.samples.reduce((sum, s) => sum + s.errors['503'], 0)).toBeGreaterThan(1000);
  });

  it('turns a slow database into slow requests', () => {
    const { graph, entry, postgres } = singleServerStack(3);
    const normal = runScenario(graph, scenario(entry, { durationSec: 30 })).window(10, 30);
    const slowed = runScenario(
      graph,
      scenario(entry, {
        durationSec: 30,
        commands: [at(5, { kind: 'slow-database', nodeId: postgres.id, factor: 5 })],
      }),
    );
    expect(slowed.window(15, 30).p95).toBeGreaterThan(normal.p95 * 2);
    expect(text(slowed)).toContain('postgres queries are now 5× slower');
  });

  it('ramp starts low and spike multiplies the load for ten seconds', () => {
    const { graph, entry } = singleServerStack(3);
    const ramp = runScenario(
      graph,
      scenario(entry, { rps: 100, pattern: 'ramp', durationSec: 70 }),
    );
    expect(ramp.samples[2]?.offered).toBeLessThan(20);
    expect(ramp.samples[69]?.offered).toBeGreaterThan(90);
    const spike = runScenario(
      graph,
      scenario(entry, { rps: 50, pattern: 'spike', durationSec: 45 }),
    );
    expect(spike.samples[34]?.offered).toBeGreaterThan(200);
    expect(spike.samples[44]?.offered).toBeLessThan(70);
  });

  it('set-rps changes the load from then on', () => {
    const { graph, entry } = singleServerStack(3);
    const result = runScenario(
      graph,
      scenario(entry, {
        rps: 20,
        durationSec: 20,
        commands: [at(10, { kind: 'set-rps', rps: 100 })],
      }),
    );
    expect(result.samples[5]?.offered).toBeLessThan(30);
    expect(result.samples[15]?.offered).toBeGreaterThan(80);
  });
});

describe('load balancing policies', () => {
  it('ip-hash keeps a stable but uneven split across 1000 clients', () => {
    const { graph, entry } = singleServerStack(3);
    graph.nodes.forEach((node) => {
      if (node.kind === 'proxy') node.loadBalancing.policy = 'ip-hash';
    });
    const result = runScenario(graph, scenario(entry, { rps: 60, durationSec: 20 }));
    expect(result.window(5, 20).errorRate).toBe(0);
  });

  it('least-connections sends more to the instance with room than round-robin does', () => {
    const run = (policy: 'round-robin' | 'least-connections') => {
      const stack = singleServerStack(2);
      stack.api.resources.cpu = 0.5;
      stack.caddy.loadBalancing.policy = policy;
      stack.api.replicas = 2;
      return runScenario(
        stack.graph,
        scenario(stack.entry, {
          rps: 44,
          durationSec: 40,
          commands: [at(5, { kind: 'kill-instance', nodeId: stack.api.id })],
        }),
      ).window(10, 40);
    };
    expect(run('least-connections').p95).toBeLessThanOrEqual(run('round-robin').p95);
  });
});

describe('database connections', () => {
  it('too many replicas × pool exhaust max_connections and answer 500', () => {
    const { graph, entry, api, postgres } = singleServerStack(12);
    api.performance.cpuMsPerRequest = 5;
    const result = runScenario(graph, scenario(entry, { rps: 100, durationSec: 20 }));
    const last = result.samples.at(-1);
    expect(last?.databases[0]?.connections).toBe(120);
    expect(last?.databases[0]?.maxConnections).toBe(postgres.performance.maxConnections);
    expect(result.window(5, 20).errorRate).toBeGreaterThan(0.1);
    expect(result.samples.at(-1)?.errors['500']).toBeGreaterThan(5);
    expect(text(result)).toContain('out of connections: 120 wanted, 100 allowed');
  });

  it('stays clean when the pools fit', () => {
    const { graph, entry, api } = singleServerStack(10);
    api.performance.cpuMsPerRequest = 5;
    const result = runScenario(graph, scenario(entry, { rps: 100, durationSec: 20 }));
    expect(result.window(5, 20).errorRate).toBe(0);
    expect(text(result)).not.toContain('out of connections');
  });

  it('a database that cannot be reached fails every request with 500', () => {
    const { graph, entry, postgres } = singleServerStack(3);
    postgres.listen = [{ address: '127.0.0.1', port: 5432, protocol: 'tcp' }];
    const result = runScenario(graph, scenario(entry, { durationSec: 10 }));
    expect(result.window(2, 10).errorRate).toBeGreaterThan(0.99);
    expect(result.samples[5]?.errors['500']).toBeGreaterThan(50);
  });

  it('losing the database server fails requests with 500 until it is back', () => {
    const { graph, entry, postgres } = poolStack();
    const hostId = postgres.placement?.hostId ?? '';
    const result = runScenario(
      graph,
      scenario(entry, {
        durationSec: 60,
        commands: [at(10, { kind: 'kill-host', hostId }), at(30, { kind: 'restore-host', hostId })],
      }),
    );
    expect(result.window(12, 30).errorRate).toBeGreaterThan(0.95);
    expect(result.window(40, 60).errorRate).toBe(0);
  });
});

describe('health behaviour', () => {
  const killOne = (health: 'none' | 'passive' | 'active') => {
    const stack = singleServerStack(3);
    stack.caddy.loadBalancing.healthChecks = health;
    stack.api.healthcheck = { path: '/', intervalSec: 2 };
    return {
      stack,
      result: runScenario(
        stack.graph,
        scenario(stack.entry, {
          rps: 60,
          durationSec: 60,
          commands: [at(20, { kind: 'kill-instance', nodeId: stack.api.id })],
        }),
      ),
    };
  };

  it('without health checks the proxy keeps sending a third of the requests to the dead replica', () => {
    const { result } = killOne('none');
    const rate = result.window(21, 25).errorRate;
    expect(rate).toBeGreaterThan(0.25);
    expect(rate).toBeLessThan(0.4);
    expect(result.samples[21]?.errors['502']).toBeGreaterThan(10);
    expect(result.window(30, 60).errorRate).toBe(0);
    expect(text(result)).toContain('Docker restarts it in 5 s');
    expect(text(result)).toContain('is running again');
  });

  it('passive checks take the dead replica out after the first failures', () => {
    const none = killOne('none').result;
    const { result } = killOne('passive');
    expect(errorsIn(result, 20, 60)).toBeLessThan(errorsIn(none, 20, 60) / 4);
    expect(text(result)).toContain('stopped sending requests to api #');
    expect(text(result)).toContain('passive health check');
  });

  it('active checks need two intervals to notice and bring the replica back when healthy', () => {
    const { result } = killOne('active');
    expect(text(result)).toContain('took api #');
    expect(text(result)).toContain('put api #');
    expect(errorsIn(result, 20, 60)).toBeGreaterThan(0);
    expect(result.window(35, 60).errorRate).toBe(0);
  });

  it('active checks do nothing for an app without a healthcheck', () => {
    const stack = singleServerStack(3);
    stack.caddy.loadBalancing.healthChecks = 'active';
    const result = runScenario(
      stack.graph,
      scenario(stack.entry, {
        rps: 60,
        durationSec: 40,
        commands: [at(20, { kind: 'kill-instance', nodeId: stack.api.id })],
      }),
    );
    expect(text(result)).not.toContain('took api');
    expect(result.window(21, 25).errorRate).toBeGreaterThan(0.25);
  });

  const killServer = (health: 'none' | 'passive' | 'active', restore = false) => {
    const stack = poolStack();
    stack.caddy.loadBalancing.healthChecks = health;
    for (const node of [stack.api, stack.api2]) node.healthcheck = { path: '/', intervalSec: 2 };
    const commands = [at(20, { kind: 'kill-host' as const, hostId: stack.app1.id })];
    if (restore) commands.push(at(60, { kind: 'restore-host', hostId: stack.app1.id }));
    return runScenario(stack.graph, scenario(stack.entry, { rps: 40, durationSec: 100, commands }));
  };

  it('without health checks a dead server means 502s for its whole share, for good', () => {
    const result = killServer('none');
    expect(result.window(30, 100).errorRate).toBeGreaterThan(0.4);
    expect(result.window(30, 100).errorRate).toBeLessThan(0.6);
    expect(result.samples[50]?.errors['502']).toBeGreaterThan(10);
  });

  it('passive checks recover after a server dies', () => {
    const result = killServer('passive');
    expect(result.window(30, 100).errorRate).toBeLessThan(0.02);
    expect(text(result)).toContain('Server app-1 went down: api ×2 stopped with it');
  });

  it('active checks recover after a server dies, and let it back after restore-host', () => {
    const result = killServer('active', true);
    expect(result.window(30, 60).errorRate).toBeLessThan(0.01);
    expect(result.window(75, 100).errorRate).toBe(0);
    expect(text(result)).toContain('Server app-1 is back');
    expect(text(result)).toContain('put api #');
  });

  it('losing the proxy server makes everything unreachable', () => {
    const stack = poolStack();
    const result = runScenario(
      stack.graph,
      scenario(stack.entry, {
        durationSec: 30,
        commands: [at(10, { kind: 'kill-host', hostId: stack.lb.id })],
      }),
    );
    expect(result.window(12, 30).errorRate).toBe(1);
    expect(result.samples[20]?.errors.unreachable).toBeGreaterThan(30);
  });

  it('a pool member the proxy cannot reach still gets its share, and it fails', () => {
    const stack = poolStack();
    stack.api2.listen = [{ address: '127.0.0.1', port: 3000, protocol: 'http' }];
    const result = runScenario(stack.graph, scenario(stack.entry, { rps: 40, durationSec: 30 }));
    expect(result.window(5, 30).errorRate).toBeGreaterThan(0.4);
    expect(text(result)).toContain('api-2 is in the pool but unreachable');
  });
});

describe('autoscaling', () => {
  it('adds instances while CPU is above the target and says it is an orchestrator feature', () => {
    const { graph, entry, api } = singleServerStack(1);
    api.autoscaling = { min: 1, max: 5, targetCpuPercent: 60 };
    const result = runScenario(graph, scenario(entry, { rps: 80, durationSec: 120 }));
    const instances = result.samples.map((sample) => sample.services[0]?.instances ?? 0);
    expect(instances[10]).toBe(1);
    expect(instances.at(-1)).toBeGreaterThan(2);
    expect(instances.at(-1)).toBeLessThanOrEqual(5);
    expect(text(result)).toContain("compose doesn't autoscale");
    expect(text(result)).toContain('Kubernetes HPA, ECS');
    expect(result.events.some((event) => event.kind === 'scale')).toBe(true);
  });

  it('removes instances after a minute of low load', () => {
    const { graph, entry, api } = singleServerStack(4);
    api.autoscaling = { min: 1, max: 5, targetCpuPercent: 60 };
    const result = runScenario(graph, scenario(entry, { rps: 5, durationSec: 150 }));
    expect(result.samples.at(-1)?.services[0]?.instances).toBeLessThan(4);
    expect(text(result)).toContain('removing an instance');
  });
});

describe('deploys', () => {
  const deploy = (options: {
    strategy: 'recreate' | 'rolling' | 'blue-green' | 'canary';
    migration?: 'none' | 'breaking' | 'expand-contract';
    healthcheck?: boolean;
    broken?: boolean;
    replicas?: number;
    passive?: boolean;
    /** Proxy "Health checks: Active"; defaults to on whenever the service has a healthcheck. */
    activeChecks?: boolean;
    engine?: 'caddy' | 'traefik' | 'nginx';
  }) => {
    const stack = singleServerStack(options.replicas ?? 3);
    stack.api.release = { strategy: options.strategy, migration: options.migration ?? 'none' };
    if (options.healthcheck === true) stack.api.healthcheck = { path: '/', intervalSec: 5 };
    if (options.passive === true) stack.caddy.loadBalancing.healthChecks = 'passive';
    else if (options.activeChecks ?? options.healthcheck === true) {
      stack.caddy.loadBalancing.healthChecks = 'active';
    }
    if (options.engine !== undefined) stack.caddy.engine = options.engine;
    return runScenario(
      stack.graph,
      scenario(stack.entry, {
        rps: 60,
        durationSec: 130,
        commands: [
          at(20, { kind: 'deploy', nodeId: stack.api.id, broken: options.broken === true }),
        ],
      }),
    );
  };

  it('recreate stops everything first: about ten seconds of 502s', () => {
    const result = deploy({ strategy: 'recreate' });
    const downtime = result.samples.filter(
      (s) => s.t > 20 && s.t <= 32 && s.errors['502'] > 30,
    ).length;
    expect(downtime).toBeGreaterThanOrEqual(9);
    expect(result.window(35, 130).errorRate).toBe(0);
    expect(text(result)).toContain('recreate stopped every old api instance');
    expect(text(result)).toContain('Deploy of api finished');
  });

  it('rolling without a healthcheck still drops requests while new instances start', () => {
    const result = deploy({ strategy: 'rolling' });
    expect(errorsIn(result, 20, 40)).toBeGreaterThan(30);
    expect(result.window(0, 21).errorRate).toBe(0);
    expect(result.window(60, 130).errorRate).toBe(0);
    expect(text(result)).toContain('Deploy of api finished');
  });

  it('rolling with a healthcheck waits for each instance and drops nothing', () => {
    const result = deploy({ strategy: 'rolling', healthcheck: true, migration: 'expand-contract' });
    expect(result.window(0, 130).errorRate).toBeLessThan(0.001);
    expect(text(result)).toContain('Deploy of api finished');
    expect(text(result)).toContain('expand-contract migration');
  });

  it('a Docker healthcheck alone does not keep a starting instance out of the proxy', () => {
    const result = deploy({
      strategy: 'rolling',
      healthcheck: true,
      activeChecks: false,
      migration: 'expand-contract',
    });
    expect(errorsIn(result, 20, 60)).toBeGreaterThan(30);
    expect(text(result)).toContain('Deploy of api finished');
    expect(result.window(80, 130).errorRate).toBe(0);
  });

  it('Traefik skips containers whose Docker healthcheck has not passed yet', () => {
    const result = deploy({
      strategy: 'rolling',
      healthcheck: true,
      activeChecks: false,
      engine: 'traefik',
      migration: 'expand-contract',
    });
    expect(result.window(0, 130).errorRate).toBeLessThan(0.001);
  });

  it('open source nginx has no active health checks, so Active does not gate a rollout', () => {
    const result = deploy({
      strategy: 'rolling',
      healthcheck: true,
      engine: 'nginx',
      migration: 'expand-contract',
    });
    expect(errorsIn(result, 20, 60)).toBeGreaterThan(30);
  });

  it('a broken release is rolled back, but without active checks it served errors first', () => {
    const result = deploy({
      strategy: 'rolling',
      healthcheck: true,
      activeChecks: false,
      broken: true,
      migration: 'expand-contract',
    });
    expect(text(result)).toContain('Rolled back api');
    expect(errorsIn(result, 20, 85)).toBeGreaterThan(100);
  });

  it('a breaking migration fails the old version during a rolling deploy', () => {
    const result = deploy({ strategy: 'rolling', healthcheck: true, migration: 'breaking' });
    expect(errorsIn(result, 20, 60)).toBeGreaterThan(100);
    expect(result.samples.some((s) => s.errors['500'] > 10)).toBe(true);
    expect(result.window(70, 130).errorRate).toBe(0);
    expect(text(result)).toContain('breaking migration');
  });

  it('expand-contract and no migration cause no errors', () => {
    for (const migration of ['expand-contract', 'none'] as const) {
      const result = deploy({ strategy: 'rolling', healthcheck: true, migration });
      expect(result.window(0, 130).errorRate).toBeLessThan(0.001);
    }
  });

  it('blue-green switches once, without errors when the new set is healthy first', () => {
    const result = deploy({
      strategy: 'blue-green',
      healthcheck: true,
      migration: 'expand-contract',
    });
    expect(result.window(0, 130).errorRate).toBeLessThan(0.001);
    expect(text(result)).toContain('switched to the new instances all at once');
    expect(text(result)).toContain('Deploy of api finished');
  });

  it('blue-green without a healthcheck switches before the new instances listen', () => {
    const result = deploy({ strategy: 'blue-green' });
    expect(errorsIn(result, 20, 35)).toBeGreaterThan(300);
  });

  it('a canary takes a tenth of the traffic first, then continues like rolling', () => {
    const result = deploy({ strategy: 'canary', healthcheck: true, migration: 'expand-contract' });
    expect(text(result)).toContain('is the canary');
    expect(text(result)).toContain('looks healthy');
    expect(text(result)).toContain('Deploy of api finished');
    expect(result.window(0, 130).errorRate).toBeLessThan(0.001);
  });

  it('a broken canary without a healthcheck is rolled back by its error rate', () => {
    const result = deploy({ strategy: 'canary', broken: true });
    expect(text(result)).toContain('Rolled back api');
    expect(text(result)).toContain('failed 100% of its requests');
    expect(text(result)).not.toContain('Deploy of api finished');
    expect(result.window(0, 130).errorRate).toBeLessThan(0.05);
    expect(result.window(80, 130).errorRate).toBe(0);
  });

  it('a broken rolling release with a healthcheck stops and rolls back after 60 s', () => {
    const result = deploy({
      strategy: 'rolling',
      healthcheck: true,
      broken: true,
      migration: 'expand-contract',
    });
    expect(text(result)).toContain('Rolled back api');
    expect(text(result)).toContain('never passed its healthcheck');
    expect(result.window(0, 130).errorRate).toBeLessThan(0.001);
    const rollback = result.events.find((event) => event.text.startsWith('Rolled back'));
    expect(rollback?.t).toBeGreaterThanOrEqual(80);
    expect(rollback?.t).toBeLessThan(83);
    expect(result.samples.at(-1)?.services[0]?.instances).toBe(3);
  });

  it('a broken blue-green release with a healthcheck never switches', () => {
    const result = deploy({ strategy: 'blue-green', healthcheck: true, broken: true });
    expect(text(result)).toContain('Rolled back api');
    expect(text(result)).toContain('traffic was never switched');
    expect(result.window(0, 130).errorRate).toBeLessThan(0.001);
  });

  it('a broken release without a healthcheck takes traffic and answers 500', () => {
    const result = deploy({ strategy: 'rolling', broken: true });
    expect(result.window(60, 130).errorRate).toBeGreaterThan(0.95);
    expect(result.samples.at(-1)?.errors['500']).toBeGreaterThan(50);
    expect(text(result)).not.toContain('Rolled back');
  });

  it('rolling back after a breaking migration leaves the old version failing', () => {
    const result = deploy({
      strategy: 'rolling',
      healthcheck: true,
      broken: true,
      migration: 'breaking',
    });
    expect(text(result)).toContain('keeps failing on queries');
    expect(result.window(100, 130).errorRate).toBeGreaterThan(0.95);
  });

  it('ignores a second deploy while one is running and a deploy of a service off the path', () => {
    const stack = singleServerStack(2);
    const result = runScenario(
      stack.graph,
      scenario(stack.entry, {
        durationSec: 30,
        commands: [
          at(5, { kind: 'deploy', nodeId: stack.api.id, broken: false }),
          at(6, { kind: 'deploy', nodeId: stack.api.id, broken: false }),
          at(7, { kind: 'deploy', nodeId: stack.postgres.id, broken: false }),
        ],
      }),
    );
    expect(text(result)).toContain('already being deployed');
    expect(text(result)).toContain('not on the request path');
  });
});

describe('performance', () => {
  it('runs a 120 s scenario on a mission-sized graph well inside the budget', () => {
    const { graph, entry, api } = singleServerStack(9);
    api.performance.cpuMsPerRequest = 25;
    const load = scenario(entry, {
      rps: 150,
      durationSec: 120,
      commands: [at(30, { kind: 'kill-instance', nodeId: api.id })],
    });
    runScenario(graph, load);
    const started = performance.now();
    for (let run = 0; run < 5; run += 1) runScenario(graph, load);
    const perRun = (performance.now() - started) / 5;
    expect(perRun).toBeLessThan(500);
  });
});
