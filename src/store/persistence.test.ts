import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { graphOf, app } from '../engine/testing';
import { browserPersistence } from './persistence';

class MemoryStorage {
  readonly data = new Map<string, string>();
  quota = Infinity;
  get length(): number {
    return this.data.size;
  }
  key(index: number): string | null {
    return [...this.data.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    if (this.data.size >= this.quota && !this.data.has(key)) {
      throw new DOMException('full', 'QuotaExceededError');
    }
    this.data.set(key, value);
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
}

describe('debrief storage', () => {
  let storage: MemoryStorage;
  beforeEach(() => {
    storage = new MemoryStorage();
    vi.stubGlobal('localStorage', storage);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('survives a full storage on every debrief write', () => {
    storage.quota = 0;
    const graph = graphOf(app('api'));
    expect(() => {
      browserPersistence.setJournal('p', [{ at: 1, kind: 'hint', text: 'Hint 1', ok: true }]);
      browserPersistence.setMissionStart('p', { at: 1, graph });
      browserPersistence.setMissionCompletedAt('p', 2);
    }).not.toThrow();
    expect(browserPersistence.getMissionStart('p')).toBeNull();
  });

  it('stores only the start graph and reads it back through project validation', () => {
    const graph = graphOf(app('api'));
    browserPersistence.setMissionStart('p', { at: 5, graph });
    const raw = JSON.parse(storage.getItem('infra-lab:mission-start:p') ?? 'null') as {
      project: { layout: unknown };
    };
    expect(raw.project.layout).toEqual({});
    expect(browserPersistence.getMissionStart('p')).toEqual({ at: 5, graph });
    storage.setItem('infra-lab:mission-start:q', JSON.stringify({ at: 5, project: { bad: true } }));
    expect(browserPersistence.getMissionStart('q')).toBeNull();
  });

  it('prunes the records of projects that no longer exist', () => {
    const graph = graphOf(app('api'));
    for (const id of ['keep', 'gone']) {
      browserPersistence.setMissionStart(id, { at: 1, graph });
      browserPersistence.setJournal(id, []);
    }
    browserPersistence.setMissionId('gone', 'first-deploy');
    browserPersistence.pruneMissionRecords(['keep']);
    expect([...storage.data.keys()].sort()).toEqual([
      'infra-lab:mission-journal:keep',
      'infra-lab:mission-start:keep',
      'infra-lab:mission:gone',
    ]);
  });
});
