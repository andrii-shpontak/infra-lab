import { mulberry32 } from '../../engine/simulation/prng';
import { createCounterRandom } from '../../engine/counterRandom';
import { trace } from '../../engine/reachability/trace';
import type { Mission, MissionGoal } from '../../engine/missions/types';
import type { InfraGraph, LabProject } from '../../engine/model/types';
import { BASELINE_IDS, baselineGoals, buildBaseline, type BaselineId } from './baselines';
import {
  formatIncidentCode,
  incidentMissionId,
  parseIncidentCode,
  type IncidentCode,
} from './code';
import { FAULTS, type Fault } from './faults';

const REFERENCE_DATE = new Date('2026-01-01T00:00:00Z');

interface Plan {
  baseline: BaselineId;
  faults: Fault[];
}

function plan({ seed, level }: IncidentCode): Plan | null {
  const random = mulberry32(seed);
  const baseline = BASELINE_IDS[Math.floor(random() * BASELINE_IDS.length)];
  if (baseline === undefined) return null;
  const pool = FAULTS.filter((fault) => fault.baselines.includes(baseline));
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const swap = pool[i];
    const other = pool[j];
    if (swap === undefined || other === undefined) return null;
    pool[i] = other;
    pool[j] = swap;
  }
  const faults: Fault[] = [];
  for (const fault of pool) {
    if (faults.length === level) break;
    const clashes = faults.some(
      (chosen) =>
        chosen.touches.some((touch) => fault.touches.includes(touch)) ||
        (level === 3 && chosen.layer === fault.layer),
    );
    if (!clashes) faults.push(fault);
  }
  return faults.length === level ? { baseline, faults } : null;
}

const symptomOf = (graph: InfraGraph, goal: MissionGoal): string | null => {
  const { trace: request } = goal.check(graph);
  if (request === null) return null;
  const { outcome } = trace(graph, request);
  return outcome.kind === 'blocked' ? outcome.symptom : null;
};

function alertFor(graph: InfraGraph, goals: readonly MissionGoal[]): string[] {
  const broken = goals.filter((goal) => !goal.keep);
  const brokenIds = new Set(broken.map((goal) => goal.id));
  const lines: string[] = [];
  for (const goal of broken) {
    const symptom = symptomOf(graph, goal);
    const seen = (prefix: string): string => (symptom === null ? '' : ` ${prefix} \`${symptom}\``);
    if (goal.id === 'app-up') {
      lines.push(`Users report https://app.example.com is down.${seen('From the outside:')}`);
    } else if (goal.id === 'api-up') {
      lines.push(`Clients report https://api.example.com is failing.${seen('From the outside:')}`);
    } else if (goal.id === 'api-database') {
      lines.push(`api is running, but its requests to the database fail.${seen('Its logs show:')}`);
    } else if (goal.id === 'db-closed') {
      lines.push(
        `A port scan from the internet finds PostgreSQL answering: ${goal.text.replace(/ is closed to the internet$/, '')}.`,
      );
    } else if (goal.id === 'audit-clean') {
      if (!brokenIds.has('db-closed'))
        lines.push('The security audit flags a database reachable from the internet.');
    } else if (goal.id.startsWith('ssh-')) {
      lines.push(
        `You cannot SSH to ${goal.id.slice(4)} from your laptop.${seen('Your terminal shows:')}`,
      );
    }
  }
  return lines;
}

const SYMPTOM_TITLES: readonly [string, string][] = [
  ['app-up', 'The site is down'],
  ['api-up', 'The API is failing'],
  ['api-database', 'The API lost its database'],
  ['db-closed', 'The database is open to the world'],
  ['audit-clean', 'The audit is red'],
];

function symptomTitle(goals: readonly MissionGoal[]): string {
  const broken = new Set(goals.filter((goal) => !goal.keep).map((goal) => goal.id));
  const match = SYMPTOM_TITLES.find(([id]) => broken.has(id));
  if (match) return match[1];
  return [...broken].some((id) => id.startsWith('ssh-'))
    ? 'SSH is locked out'
    : 'Something is broken';
}

function buildMission(code: IncidentCode, chosen: Plan): Mission {
  const text = formatIncidentCode(code);
  const baseGoals = baselineGoals(
    buildBaseline(chosen.baseline, text, createCounterRandom(), REFERENCE_DATE),
  );
  const faulted = buildBaseline(chosen.baseline, text, createCounterRandom(), REFERENCE_DATE);
  for (const fault of chosen.faults) fault.apply(faulted.graph);
  const goals = baseGoals.map((goal) => ({ ...goal, keep: goal.check(faulted.graph).done }));
  const alert = alertFor(faulted.graph, goals);
  const [first] = chosen.faults;
  if (first === undefined) throw new Error('An incident has at least one fault');
  // With several faults the first one's title would name a cause the alert does not show yet.
  const title = code.level === 1 ? first.title : symptomTitle(goals);

  return {
    id: incidentMissionId(code),
    number: 0,
    title,
    tagline: `${String(code.level)} ${code.level === 1 ? 'fault' : 'faults'} to find and fix.`,
    brief: alert,
    topics: chosen.faults.map((fault) => fault.layer),
    build(random, now): LabProject {
      const project = buildBaseline(chosen.baseline, `Incident ${text}`, random, now);
      for (const fault of chosen.faults) fault.apply(project.graph);
      return project;
    },
    goals,
    hints: chosen.faults.flatMap((fault) => fault.hints),
    lessons: chosen.faults.map((fault) => ({
      text: `${fault.rootCause.title}. ${fault.rootCause.explanation} ${fault.rootCause.fix}`,
      docsUrl: fault.rootCause.docsUrl,
    })),
    incident: {
      code: text,
      level: code.level,
      alert,
      rootCauses: chosen.faults.map((fault) => fault.rootCause),
    },
  };
}

/** The same code builds the same incident everywhere; `null` for anything that is not a valid code. */
export function incidentMission(codeText: string): Mission | null {
  const code = parseIncidentCode(codeText);
  if (code === null) return null;
  const chosen = plan(code);
  return chosen === null ? null : buildMission(code, chosen);
}
