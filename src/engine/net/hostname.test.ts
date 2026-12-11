import { describe, expect, it } from 'vitest';
import { isHostname } from './hostname';

describe('isHostname', () => {
  it.each(['app', 'app.example.com', 'APP.Example.com', 'a-b.example.com', 'example.com.'])(
    'accepts %j',
    (value) => {
      expect(isHostname(value)).toBe(true);
    },
  );
  it.each(['', '.', 'a..b', '-a.com', 'a-.com', 'a_b.com', 'a b.com', `${'a'.repeat(64)}.com`])(
    'rejects %j',
    (value) => {
      expect(isHostname(value)).toBe(false);
    },
  );
  it('can require a dot', () => {
    expect(isHostname('localhost', { requireDot: true })).toBe(false);
    expect(isHostname('example.com', { requireDot: true })).toBe(true);
  });
});
