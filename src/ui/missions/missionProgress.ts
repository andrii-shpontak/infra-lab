import { evaluateMission } from '../../engine/missions/evaluate';
import type { Mission, MissionProgress } from '../../engine/missions/types';
import type { InfraGraph } from '../../engine';

// Same idea as analysis.ts: immer hands out a new graph reference only on change,
// so each graph is evaluated once however many components ask.
const cache = new WeakMap<InfraGraph, Map<string, MissionProgress>>();

export function progressFor(mission: Mission, graph: InfraGraph): MissionProgress {
  let byMission = cache.get(graph);
  if (byMission === undefined) {
    byMission = new Map();
    cache.set(graph, byMission);
  }
  let progress = byMission.get(mission.id);
  if (progress === undefined) {
    progress = evaluateMission(mission, graph);
    byMission.set(mission.id, progress);
  }
  return progress;
}
