import type { InfraGraph } from '../model/types';
import type { Mission, MissionProgress } from './types';

export function evaluateMission(mission: Mission, graph: InfraGraph): MissionProgress {
  const goals = mission.goals.map((goal) => ({
    id: goal.id,
    text: goal.text,
    keep: goal.keep,
    ...goal.check(graph),
  }));
  return { goals, complete: goals.every((goal) => goal.done) };
}
