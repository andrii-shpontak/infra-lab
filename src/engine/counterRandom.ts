import type { Random } from './random';

/** Deterministic Random for tests: ids are `id-1`, `id-2`, ...; secrets are padded counters. */
export function createCounterRandom(): Random {
  let idCounter = 0;
  let secretCounter = 0;
  return {
    id() {
      idCounter += 1;
      return `id-${String(idCounter)}`;
    },
    secret(length) {
      secretCounter += 1;
      return `s${String(secretCounter)}`.padEnd(length, 'x').slice(0, length);
    },
  };
}
