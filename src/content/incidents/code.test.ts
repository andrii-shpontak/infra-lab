import { describe, expect, it } from 'vitest';
import {
  formatIncidentCode,
  incidentFromHash,
  incidentLink,
  incidentMissionId,
  parseIncidentCode,
  parseIncidentMissionId,
} from './code';

describe('parseIncidentCode', () => {
  it('accepts valid codes and round-trips them', () => {
    expect(parseIncidentCode('k3x9a-2')).toEqual({ seed: Number.parseInt('k3x9a', 36), level: 2 });
    expect(parseIncidentCode('0-1')).toEqual({ seed: 0, level: 1 });
    expect(parseIncidentCode('1z141z3-3')).toEqual({ seed: 0xffffffff, level: 3 });
    expect(parseIncidentCode(' K3X9A-2 ')).toEqual(parseIncidentCode('k3x9a-2'));
    expect(formatIncidentCode({ seed: 0xffffffff, level: 3 })).toBe('1z141z3-3');
  });

  it.each([
    '',
    'abc',
    'k3x9a-4',
    'k3x9a-0',
    '-1',
    'k3x9a',
    'k3x9a-',
    '1z141z4-1',
    'zzzzzzz-1',
    '00-1',
    'k3x9a-12',
    'k_x-1',
  ])('rejects %j', (text) => {
    expect(parseIncidentCode(text)).toBeNull();
  });
});

describe('incident ids and links', () => {
  it('maps a code to a mission id and back', () => {
    const code = { seed: 123456, level: 2 as const };
    expect(incidentMissionId(code)).toBe(`incident:${formatIncidentCode(code)}`);
    expect(parseIncidentMissionId(incidentMissionId(code))).toEqual(code);
    expect(parseIncidentMissionId('first-deploy')).toBeNull();
    expect(parseIncidentMissionId('incident:nope')).toBeNull();
  });

  it('builds a link that the hash parser reads back', () => {
    const code = { seed: 99, level: 1 as const };
    const link = incidentLink(code, 'https://x.test/app/');
    expect(link).toBe(`https://x.test/app/#incident=${formatIncidentCode(code)}`);
    expect(incidentFromHash(link.slice(link.indexOf('#')))).toEqual(code);
    expect(incidentFromHash('#p=abc')).toBeNull();
    expect(incidentFromHash('#incident=bad')).toBeNull();
  });
});
