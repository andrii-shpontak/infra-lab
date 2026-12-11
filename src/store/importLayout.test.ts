import { describe, expect, it } from 'vitest';
import { importPositions } from './importLayout';

describe('importPositions', () => {
  it('puts proxies, apps and databases in their own columns', () => {
    expect(importPositions([], ['proxy', 'app', 'app', 'database'])).toEqual([
      { x: 0, y: 0 },
      { x: 340, y: 0 },
      { x: 340, y: 160 },
      { x: 680, y: 0 },
    ]);
  });

  it('starts to the right of the existing cards, aligned with the topmost one', () => {
    const [first] = importPositions(
      [
        { x: 0, y: 40 },
        { x: 300, y: 200 },
      ],
      ['proxy'],
    );
    expect(first).toEqual({ x: 300 + 340 + 120, y: 40 });
  });

  it('returns nothing for no cards', () => {
    expect(importPositions([{ x: 1, y: 1 }], [])).toEqual([]);
  });
});
