import { describe, expect, it } from 'vitest';
import { MISSIONS } from '../content/missions';
import { app, graphOf } from '../engine/testing';
import {
  nextHintCount,
  nextMissionAfter,
  startingView,
  traceJournalEntry,
  withCompleted,
} from './missionState';

describe('nextHintCount', () => {
  it('reveals one hint at a time up to the total', () => {
    expect(nextHintCount(0, 4)).toBe(1);
    expect(nextHintCount(3, 4)).toBe(4);
    expect(nextHintCount(4, 4)).toBe(4);
  });
  it('treats a corrupt negative count as none shown', () => {
    expect(nextHintCount(-5, 4)).toBe(1);
  });
});

describe('withCompleted', () => {
  it('appends a new id', () => {
    expect(withCompleted(['a'], 'b')).toEqual(['a', 'b']);
  });
  it('returns the same array when the id is already there', () => {
    const done = ['a'];
    expect(withCompleted(done, 'a')).toBe(done);
  });
});

describe('nextMissionAfter', () => {
  it('walks the list in order and ends after the last mission', () => {
    expect(nextMissionAfter(MISSIONS, 'first-deploy')?.id).toBe('localhost-trap');
    expect(nextMissionAfter(MISSIONS, 'cloudflare-front')?.id).toBe('scaling');
    expect(nextMissionAfter(MISSIONS, 'chaos')?.id).toBe('aws-style');
    expect(nextMissionAfter(MISSIONS, 'zero-open-ports')?.id).toBe('kubernetes');
    expect(nextMissionAfter(MISSIONS, 'network-policy')?.id).toBe('debug-from-terminal');
    expect(nextMissionAfter(MISSIONS, 'debug-from-terminal')?.id).toBe('certificate-wont-issue');
    expect(nextMissionAfter(MISSIONS, 'certificate-wont-issue')?.id).toBe('out-of-memory');
    expect(nextMissionAfter(MISSIONS, 'backups-that-survive')).toBeNull();
    expect(nextMissionAfter(MISSIONS, 'unknown')).toBeNull();
  });
});

describe('startingView', () => {
  it('opens staging in Services and the rest in Topology', () => {
    const views = MISSIONS.map((mission) => [mission.number, startingView(mission)]);
    expect(views.filter(([, view]) => view === 'services')).toEqual([[6, 'services']]);
  });
});

describe('traceJournalEntry', () => {
  it('words an ACME probe differently from a normal trace of the same target', () => {
    const node = app('api');
    const graph = graphOf(node);
    const source = { kind: 'service', nodeId: node.id } as const;
    const plain = traceJournalEntry(graph, { source, target: 'api:3000' });
    const probe = traceJournalEntry(graph, { source, target: 'api:3000', purpose: 'acme' });
    expect(plain?.text).toBeDefined();
    expect(probe?.text).not.toBe(plain?.text);
    expect(probe?.text).toContain('acme');
  });
});
