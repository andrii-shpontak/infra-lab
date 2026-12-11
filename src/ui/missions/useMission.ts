import { MISSIONS } from '../../content/missions';
import type { Mission, MissionProgress } from '../../engine/missions/types';
import { useLab } from '../../store';
import { progressFor } from './missionProgress';

export function useMission(): Mission | null {
  const missionId = useLab((s) => s.missionId);
  return MISSIONS.find((mission) => mission.id === missionId) ?? null;
}

export function useMissionProgress(): { mission: Mission; progress: MissionProgress } | null {
  const mission = useMission();
  const graph = useLab((s) => s.project?.graph);
  return mission && graph ? { mission, progress: progressFor(mission, graph) } : null;
}
