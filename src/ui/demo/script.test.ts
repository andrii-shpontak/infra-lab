import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../../engine/counterRandom';
import { diffOutputs, generateProject, trace, type TraceResult } from '../../engine';
import { createLabStore, type LabStore } from '../../store/labStore';
import { fakePersistence } from '../../store/testPersistence';
import { useTerminal } from '../terminal/terminalStore';
import { DEMO_DOMAIN, DEMO_STEPS, DEMO_TRACE } from './script';

function demoStore(): LabStore {
  let tick = 0;
  const store = createLabStore({
    random: createCounterRandom(),
    persistence: fakePersistence(),
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, (tick += 1))),
  });
  store.getState().newProject('multi-cloud');
  store.getState().renameProject('Demo');
  return store;
}

function traceNow(store: LabStore): TraceResult {
  const { project, trace: request } = store.getState();
  if (!project || !request) throw new Error('No trace to inspect');
  return trace(project.graph, request);
}

const outcomeKind = (store: LabStore): string => traceNow(store).outcome.kind;

function stepNamed(id: string) {
  const step = DEMO_STEPS.find((s) => s.id === id);
  if (!step) throw new Error(`No demo step ${id}`);
  return step;
}

describe('demo script', () => {
  it('is not a mission, so diagnose-first cannot hide the trace', () => {
    expect(demoStore().getState().missionId).toBeNull();
  });

  it('applies every step without throwing', () => {
    const store = demoStore();
    for (const step of DEMO_STEPS) {
      expect(() => {
        step.apply(store);
      }, step.id).not.toThrow();
    }
  });

  it('closes the full-screen panel on mobile for the steps that show the packet', () => {
    const store = demoStore();
    for (const id of ['trace', 'blocked', 'fix']) {
      stepNamed(id).apply(store, true);
      expect(store.getState().bottomPanel.open, id).toBe(false);
      expect(store.getState().trace, id).not.toBeNull();
      stepNamed(id).apply(store);
      expect(store.getState().bottomPanel.open, id).toBe(true);
    }
  });

  it('reaches the target, is blocked after the break and reaches it again after the fix', () => {
    const store = demoStore();
    stepNamed('trace').apply(store);
    expect(outcomeKind(store)).toBe('reached');

    stepNamed('break').apply(store);
    stepNamed('blocked').apply(store);
    const blocked = traceNow(store);
    expect(blocked.outcome.kind).not.toBe('reached');
    const failing = blocked.hops.find((hop) => hop.status === 'fail');
    expect(failing?.layer).toBe('cloud-firewall');

    stepNamed('fix').apply(store);
    expect(outcomeKind(store)).toBe('reached');
    expect(store.getState().trace?.target).toBe(DEMO_TRACE.target);
  });

  it('leaves a non-empty diff of generated files after the fix', () => {
    const store = demoStore();
    stepNamed('break').apply(store);
    stepNamed('fix').apply(store);
    const { project, changesBase } = store.getState();
    if (!project || !changesBase) throw new Error('Expected a project and a baseline');
    const diffs = diffOutputs(generateProject(changesBase.project), generateProject(project));
    expect(diffs.length).toBeGreaterThan(0);
  });

  it('runs curl in the terminal and shows the changes and terminal tabs', () => {
    const store = demoStore();
    stepNamed('changes').apply(store);
    expect(store.getState().bottomPanel).toEqual({ open: true, tab: 'changes' });
    stepNamed('terminal').apply(store);
    expect(store.getState().bottomPanel.tab).toBe('terminal');
    const key = `${store.getState().project?.id ?? ''}:laptop`;
    const entry = useTerminal.getState().screens[key]?.at(-1);
    expect(entry?.command).toBe(`curl -v https://${DEMO_DOMAIN}`);
  });
});
