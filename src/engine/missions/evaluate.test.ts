import { describe, expect, it } from 'vitest';
import { graphOf } from '../testing';
import { evaluateMission } from './evaluate';
import type { Mission } from './types';

const goalOf = (id: string, keep: boolean, done: boolean) => ({
  id,
  text: `goal ${id}`,
  keep,
  check: () => ({ done, detail: done ? null : `${id} fails`, trace: null }),
});

const missionWith = (...goals: ReturnType<typeof goalOf>[]): Mission => ({
  id: 'm',
  number: 1,
  title: 'm',
  tagline: '',
  brief: [],
  topics: [],
  build: () => {
    throw new Error('not used');
  },
  goals,
  hints: [],
  lessons: [],
});

describe('evaluateMission', () => {
  it('lists every goal with its result and is complete only when all are done', () => {
    const progress = evaluateMission(
      missionWith(goalOf('a', false, true), goalOf('b', true, false)),
      graphOf(),
    );
    expect(progress.complete).toBe(false);
    expect(progress.goals).toEqual([
      { id: 'a', text: 'goal a', keep: false, done: true, detail: null, trace: null },
      { id: 'b', text: 'goal b', keep: true, done: false, detail: 'b fails', trace: null },
    ]);
    expect(
      evaluateMission(missionWith(goalOf('a', false, true), goalOf('b', true, true)), graphOf())
        .complete,
    ).toBe(true);
  });
});
