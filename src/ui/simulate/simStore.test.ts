import { afterEach, describe, expect, it } from 'vitest';
import { singleServerStack } from '../../engine/simulation/testing';
import { simStore, type SimContext } from './simStore';

function context(): SimContext {
  const { graph, entry } = singleServerStack(2);
  const environmentId = graph.nodes[0]?.environmentId ?? '';
  return { graph, environmentId, entry };
}

afterEach(() => {
  simStore.getState().setSpeed(1);
  simStore.getState().reset();
});

describe('simStore', () => {
  it('starts on play and collects a sample per simulated second', () => {
    const ctx = context();
    simStore.getState().setSpeed(5);
    simStore.getState().play(ctx);
    expect(simStore.getState().running).toBe(true);

    // 20 frames of 100 ms at 5x is 10 simulated seconds.
    for (let i = 0; i < 20; i += 1) simStore.getState().frame(100, 1000 + i * 200);
    const { sim, samples, stats } = simStore.getState();
    expect(sim?.t).toBe(10_000);
    expect(samples.length).toBe(sim?.samples.length);
    expect(samples.length).toBe(10);
    expect(stats?.services.size).toBeGreaterThan(0);
  });

  it('applies chaos commands and remembers what to restore', () => {
    const ctx = context();
    const hostId = ctx.graph.hosts[0]?.id ?? '';
    simStore.getState().command(ctx, { kind: 'kill-host', hostId });
    expect(simStore.getState().downHosts).toEqual([hostId]);
    expect(simStore.getState().stats?.downHosts.has(hostId)).toBe(true);

    simStore.getState().restore();
    expect(simStore.getState().downHosts).toEqual([]);
  });

  it('remembers a killed cluster node and restores it', () => {
    const ctx = context();
    const hostId = ctx.graph.hosts[0]?.id ?? '';
    simStore.getState().command(ctx, { kind: 'kill-node', hostId, nodeIndex: 1 });
    expect(simStore.getState().downNodes).toEqual([{ hostId, nodeIndex: 1 }]);

    simStore.getState().restore();
    expect(simStore.getState().downNodes).toEqual([]);
  });

  it('changes the rate of a running simulation and clears everything on reset', () => {
    const ctx = context();
    simStore.getState().play(ctx);
    simStore.getState().setForm({ rps: 400 });
    expect(simStore.getState().form.rps).toBe(400);

    simStore.getState().reset();
    const state = simStore.getState();
    expect(state.sim).toBeNull();
    expect(state.running).toBe(false);
    expect(state.samples).toEqual([]);
    expect(state.stats).toBeNull();
  });
});
