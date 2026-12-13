import { describe, expect, it } from 'vitest';
import { runScenario } from './index';
import { scenario, singleServerStack } from './testing';
import type { ScenarioResult } from './types';

const text = (result: ScenarioResult): string =>
  result.events.map((event) => event.text).join('\n');

describe('resource limits in the simulation', () => {
  it('fails every request when the traced app cannot stay up', () => {
    const { graph, api, entry } = singleServerStack(2);
    api.resources.memoryMb = 256;
    api.performance.peakMemoryMb = 600;
    const result = runScenario(graph, scenario(entry, { durationSec: 10 }));
    expect(result.window(0, 11).errorRate).toBe(1);
    expect(text(result)).toContain('api keeps restarting: OOMKilled (exit code 137)');
  });

  it('fails the database calls when its disk is full', () => {
    const { graph, host, api, entry } = singleServerStack(1);
    host.diskGb = 40;
    api.performance.logMbPerDay = 400;
    const result = runScenario(graph, scenario(entry, { durationSec: 10 }));
    expect(result.window(0, 11).errorRate).toBeGreaterThan(0.9);
    expect(text(result)).toContain("can't reach postgres");
  });

  it('starts instances the kernel killed as crashed, so the pool serves with the rest', () => {
    const { graph, host, api, entry } = singleServerStack(3);
    api.performance.peakMemoryMb = 300;
    // 300 + 40 + 200 + 3 × 300 = 1440 > 1200: the kernel kills one replica, 1140 fits.
    host.size.memoryMb = 1200;
    const result = runScenario(graph, scenario(entry, { rps: 20, durationSec: 20 }));
    expect(text(result)).toContain('1 of 3 api instances were killed by the kernel');
    expect(result.window(5, 20).errorRate).toBeGreaterThan(0);
    expect(result.window(5, 20).ok).toBeGreaterThan(0);
  });

  it('loses every autoscaled instance when the service keeps restarting', () => {
    const { graph, api, entry } = singleServerStack(1);
    api.autoscaling = { min: 3, max: 5, targetCpuPercent: 70 };
    api.resources.memoryMb = 256;
    api.performance.peakMemoryMb = 600;
    const result = runScenario(graph, scenario(entry, { durationSec: 10 }));
    expect(result.window(0, 11).errorRate).toBe(1);
  });

  it('stays quiet for a healthy stack', () => {
    const { graph, entry } = singleServerStack(3);
    const result = runScenario(graph, scenario(entry, { durationSec: 20 }));
    expect(text(result)).not.toContain('keeps restarting');
  });
});
