import { describe, expect, it } from 'vitest';
import { parseIncidentCode } from '../../content/incidents/code';
import { formatDuration, randomIncidentCode } from './incidentStart';

describe('formatDuration', () => {
  it('formats seconds, minutes and hours', () => {
    expect(formatDuration(0)).toBe('0s');
    expect(formatDuration(42_400)).toBe('42s');
    expect(formatDuration(252_000)).toBe('4m 12s');
    expect(formatDuration(3_780_000)).toBe('1h 03m');
    expect(formatDuration(-5)).toBe('0s');
  });
});

describe('randomIncidentCode', () => {
  it('produces codes the parser accepts, at the asked level', () => {
    for (const level of [1, 2, 3] as const) {
      for (let i = 0; i < 50; i += 1) {
        expect(parseIncidentCode(randomIncidentCode(level))?.level).toBe(level);
      }
    }
  });
});
