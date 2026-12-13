import type { InfraGraph, LabProject } from '../model/types';
import type { Random } from '../random';
import type { TraceRequest } from '../reachability/types';

export interface GoalResult {
  done: boolean;
  /** Why it isn't done yet, naming the concrete hop or finding; `null` when done. */
  detail: string | null;
  /** A trace that shows the current state of this goal, for the "Trace" button. */
  trace: TraceRequest | null;
}

export interface MissionGoal {
  id: string;
  text: string;
  /**
   * `keep` goals start out done and guard against "solving" a mission by
   * deleting things, e.g. "the API still reaches the database".
   */
  keep: boolean;
  check(graph: InfraGraph): GoalResult;
}

export interface MissionLesson {
  text: string;
  docsUrl: string;
}

export interface Mission {
  /** Stable slug, also the localStorage key part: `first-deploy`. */
  id: string;
  number: number;
  title: string;
  /** One line for the mission list. */
  tagline: string;
  /** Story and goal, one string per paragraph. */
  brief: string[];
  topics: string[];
  build(random: Random, now: Date): LabProject;
  goals: MissionGoal[];
  /** Revealed one at a time, from a nudge to almost the answer. */
  hints: string[];
  /** Shown when every goal is done. */
  lessons: MissionLesson[];
  /** Set for generated incidents, which show an alert instead of a brief and a post-mortem at the end. */
  incident?: IncidentInfo;
}

export interface IncidentRootCause {
  title: string;
  explanation: string;
  fix: string;
  docsUrl: string;
}

export interface IncidentInfo {
  code: string;
  level: 1 | 2 | 3;
  /** Paragraphs shown instead of the brief. */
  alert: string[];
  rootCauses: IncidentRootCause[];
}

export interface GoalStatus extends GoalResult {
  id: string;
  text: string;
  keep: boolean;
}

export interface MissionProgress {
  goals: GoalStatus[];
  /** Every goal, `keep` ones included, is done. */
  complete: boolean;
}
