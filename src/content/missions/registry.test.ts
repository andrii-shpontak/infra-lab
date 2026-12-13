import { describe, expect, it } from 'vitest';
import { MISSIONS } from './index';
import { findMission } from './registry';

describe('findMission', () => {
  it('finds the fixed missions', () => {
    for (const mission of MISSIONS) expect(findMission(mission.id)).toBe(mission);
  });

  it('generates an incident once per id', () => {
    const first = findMission('incident:k3x9a-2');
    expect(first?.incident?.code).toBe('k3x9a-2');
    expect(findMission('incident:k3x9a-2')).toBe(first);
  });

  it('returns null for unknown ids, invalid codes and null', () => {
    expect(findMission('nope')).toBeNull();
    expect(findMission('incident:abc')).toBeNull();
    expect(findMission(null)).toBeNull();
  });

  it('keeps incidents out of the numbered list', () => {
    expect(MISSIONS.some((mission) => mission.incident !== undefined)).toBe(false);
  });
});
