import type { Mission } from '../engine/missions/types';

/** Hints are revealed one at a time and never past the last one. */
export const nextHintCount = (shown: number, total: number): number =>
  Math.min(Math.max(shown, 0) + 1, total);

/** Returns the same array when the mission is already recorded, so callers can tell nothing changed. */
export const withCompleted = (completed: readonly string[], id: string): readonly string[] =>
  completed.includes(id) ? completed : [...completed, id];

export function nextMissionAfter(missions: readonly Mission[], id: string): Mission | null {
  const index = missions.findIndex((mission) => mission.id === id);
  return index === -1 ? null : (missions[index + 1] ?? null);
}

/** Mission 6 is about environments, which only the Services view shows well. */
export const startingView = (mission: Mission): 'services' | 'topology' =>
  mission.id === 'staging' ? 'services' : 'topology';
