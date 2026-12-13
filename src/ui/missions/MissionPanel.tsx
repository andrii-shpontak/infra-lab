import {
  ChevronDown,
  ChevronUp,
  Circle,
  CircleCheck,
  Database,
  Lightbulb,
  TriangleAlert,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { MISSIONS } from '../../content/missions';
import type { GoalStatus, Mission, MissionProgress } from '../../engine/missions/types';
import { labStore, useLab } from '../../store';
import { nextMissionAfter } from '../../store/missionState';
import { HelpTip } from '../HelpTip';
import { requestInspectorTab } from '../inspector/requestedTab';
import { traceOf } from '../analysis';
import { failureKey, isDiagnosed, scoreBreakdown, scoreOf } from './diagnosis';
import { DebriefButton } from './DebriefButton';
import { ChangesButton, IncidentAlert, IncidentComplete } from './IncidentPanels';
import { useMissionProgress } from './useMission';

/** Records the first completion even while the panel is hidden, e.g. in the Config view. */
export function MissionTracker() {
  const current = useMissionProgress();
  const missionId = current?.mission.id;
  const title = current?.mission.title;
  const isIncident = current?.mission.incident !== undefined;
  const complete = current?.progress.complete === true;
  const projectId = useLab((s) => s.project?.id);
  const doneGoals = useRef<{ projectId: string; ids: ReadonlySet<string> } | null>(null);
  const progress = current?.progress;
  useEffect(() => {
    if (!progress || projectId === undefined) {
      doneGoals.current = null;
      return;
    }
    const ids = new Set(progress.goals.filter((g) => g.done).map((g) => g.id));
    const before = doneGoals.current;
    doneGoals.current = { projectId, ids };
    if (before?.projectId !== projectId) return;
    for (const goal of progress.goals) {
      if (goal.done === before.ids.has(goal.id)) continue;
      labStore.getState().recordJournal({
        kind: 'goal',
        text: `${goal.done ? 'Done' : 'Broken again'}: ${goal.text}`,
        ok: goal.done,
        ...(goal.done || goal.detail === null ? {} : { firstLine: goal.detail }),
      });
    }
    if (progress.complete) return;
    const flipped = progress.goals.find((g) => !g.keep && ids.has(g.id) && !before.ids.has(g.id));
    if (flipped) {
      labStore.getState().showToast('info', `Goal done: ${flipped.text}`, {
        label: 'See file changes',
        run: () => {
          labStore.getState().setBottomPanel({ open: true, tab: 'changes' });
        },
      });
    }
  }, [progress, projectId]);
  useEffect(() => {
    if (!complete || missionId === undefined) return;
    labStore.getState().recordBestScore();
    labStore.getState().recordMissionCompleted();
    if (!isIncident && labStore.getState().recordMissionComplete(missionId)) {
      labStore.getState().showToast('info', `Mission complete: ${title ?? missionId}`);
    }
  }, [complete, missionId, title, isIncident]);
  return null;
}

const smallButton =
  'rounded-md border border-white/10 px-2.5 py-1 text-xs text-white/80 hover:bg-white/5 disabled:opacity-40';

/** Lessons carry no actions, so the migration mission gets its SQL shortcut from the panel itself. */
function TrySqlButton({ mission }: { mission: Mission }) {
  const postgresId = useLab(
    (s) =>
      s.project?.graph.nodes.find((node) => node.kind === 'database' && node.engine === 'postgres')
        ?.id,
  );
  if (mission.id !== 'zero-downtime' || postgresId === undefined) return null;
  return (
    <button
      type="button"
      className={`${smallButton} flex items-center gap-1.5`}
      onClick={() => {
        labStore.getState().select({ type: 'service', id: postgresId });
        requestInspectorTab(postgresId, 'sql');
      }}
    >
      <Database className="size-3.5" />
      Try it in SQL
    </button>
  );
}

function CompleteBadge() {
  return (
    <span className="mission-complete-badge flex size-12 shrink-0 items-center justify-center rounded-full bg-emerald-500/10">
      <svg viewBox="0 0 48 48" className="size-12" fill="none" aria-hidden="true">
        <circle
          className="mission-complete-ring"
          cx="24"
          cy="24"
          r="20"
          stroke="#34d399"
          strokeWidth="2.5"
          strokeLinecap="round"
          transform="rotate(-90 24 24)"
        />
        <path
          className="mission-complete-check"
          d="M15 25l6.5 6.5L33 18.5"
          stroke="#6ee7b7"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

function ScoreLine() {
  const diagnosis = useLab((s) => s.diagnosis);
  const hints = useLab((s) => s.hintsShown);
  if (!diagnosis.enabled) return null;
  return (
    <p className="text-xs text-white/75">
      <span className="font-semibold text-amber-200">Score {scoreOf(diagnosis, hints)}</span> (
      {scoreBreakdown(diagnosis, hints)})
    </p>
  );
}

function Complete({ mission, progress }: { mission: Mission; progress: MissionProgress }) {
  const next = nextMissionAfter(MISSIONS, mission.id);
  if (mission.incident !== undefined) {
    return (
      <IncidentComplete
        title={mission.title}
        incident={mission.incident}
        goals={<Goals progress={progress} />}
      />
    );
  }
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <CompleteBadge />
        <div>
          <p className="text-sm font-semibold text-emerald-300">Mission complete</p>
          <p className="text-xs text-white/55">{mission.title}</p>
        </div>
      </div>
      <ScoreLine />
      <Goals progress={progress} />
      <div className="space-y-1.5">
        <p className="text-xs font-semibold uppercase tracking-wide text-white/50">
          What you just learned
        </p>
        <ul className="space-y-2">
          {mission.lessons.map((lesson) => (
            <li key={lesson.text} className="text-xs leading-relaxed text-white/75">
              {lesson.text}{' '}
              <a
                href={lesson.docsUrl}
                target="_blank"
                rel="noreferrer"
                className="text-violet-300 underline"
              >
                Docs
              </a>
            </li>
          ))}
        </ul>
      </div>
      <TrySqlButton mission={mission} />
      <div className="flex flex-wrap gap-2">
        <DebriefButton />
        <ChangesButton />
      </div>
      {next ? (
        <button
          type="button"
          className="w-full rounded-md bg-violet-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-violet-500"
          onClick={() => {
            labStore.getState().startMission(next.id);
          }}
        >
          Next mission: {next.title}
        </button>
      ) : (
        <p className="text-xs text-white/55">That was the last mission. Keep experimenting here.</p>
      )}
    </div>
  );
}

/** The detail names the failing hop, so it waits for the user to locate the break themselves. */
function useDetailHidden(goal: GoalStatus): boolean {
  const graph = useLab((s) => s.project?.graph);
  const diagnosis = useLab((s) => s.diagnosis);
  const active = useLab((s) => s.missionId !== null && s.diagnosis.enabled);
  if (!active || goal.done || !graph || goal.trace === null) return false;
  const key = failureKey(traceOf(graph, goal.trace));
  return key !== null && !isDiagnosed(diagnosis, key);
}

function GoalDetail({ goal, broken }: { goal: GoalStatus; broken: boolean }) {
  const hidden = useDetailHidden(goal);
  if (goal.done || goal.detail === null) return null;
  return (
    <p className={`text-[11px] ${broken ? 'text-red-300/80' : 'text-white/45'}`}>
      {hidden ? 'Trace it and diagnose where it breaks.' : goal.detail}
    </p>
  );
}

function Goals({ progress }: { progress: MissionProgress }) {
  return (
    <ul className="space-y-2">
      {progress.goals.map((goal) => {
        const broken = goal.keep && !goal.done;
        const trace = goal.trace;
        return (
          <li key={goal.id} className="flex items-start gap-2">
            {goal.done ? (
              <CircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-400" />
            ) : (
              <Circle
                className={`mt-0.5 size-4 shrink-0 ${broken ? 'text-red-400' : 'text-white/40'}`}
              />
            )}
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className={`text-xs ${broken ? 'text-red-300' : 'text-white/85'}`}>
                {goal.text}
                {goal.keep && (
                  <span className="ml-1.5 rounded bg-white/10 px-1 py-px text-[10px] uppercase tracking-wide text-white/55">
                    keep working
                  </span>
                )}
              </p>
              <GoalDetail goal={goal} broken={broken} />
              {!goal.done && trace !== null && (
                <button
                  type="button"
                  className="text-[11px] text-violet-300 underline"
                  onClick={() => {
                    labStore.getState().openTrace(trace);
                  }}
                >
                  Trace
                </button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function Body({ mission, progress }: { mission: Mission; progress: MissionProgress }) {
  const hintsShown = useLab((s) => s.hintsShown);
  const [briefOpen, setBriefOpen] = useState(hintsShown === 0);
  const diagnosing = useLab((s) => s.diagnosis.enabled);
  const total = mission.hints.length;
  const shown = Math.min(hintsShown, total);
  const penalty = diagnosing ? ' (−15)' : '';

  if (progress.complete) return <Complete mission={mission} progress={progress} />;
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <button
          type="button"
          aria-expanded={briefOpen}
          className="flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-white/50 hover:text-white/80"
          onClick={() => {
            setBriefOpen((open) => !open);
          }}
        >
          {mission.incident === undefined ? 'Brief' : 'Alert'}
          {briefOpen ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
        </button>
        {briefOpen && mission.incident !== undefined && (
          <IncidentAlert paragraphs={mission.incident.alert} />
        )}
        {briefOpen &&
          mission.incident === undefined &&
          mission.brief.map((paragraph) => (
            <p key={paragraph} className="text-xs leading-relaxed text-white/70">
              {paragraph}
            </p>
          ))}
      </div>
      <Goals progress={progress} />
      {mission.hints.slice(0, shown).map((hint, index) => (
        <div
          key={hint}
          className="space-y-0.5 rounded-md border border-amber-400/20 bg-amber-400/5 p-2"
        >
          <p className="text-[11px] font-semibold text-amber-300">
            Hint {index + 1} of {total}
          </p>
          <p className="text-xs leading-relaxed text-white/75">{hint}</p>
        </div>
      ))}
      <button
        type="button"
        className={`${smallButton} flex items-center gap-1.5`}
        disabled={shown >= total}
        onClick={() => {
          labStore.getState().revealHint();
        }}
      >
        <Lightbulb className="size-3.5" />
        {shown >= total
          ? 'No more hints'
          : shown === 0
            ? `Hint${penalty}`
            : `Next hint (${String(shown + 1)} of ${String(total)})${penalty}`}
      </button>
      <TrySqlButton mission={mission} />
      <DiagnoseToggle />
    </div>
  );
}

function DiagnoseToggle() {
  const enabled = useLab((s) => s.diagnosis.enabled);
  return (
    <label className="flex cursor-pointer items-center gap-2 text-xs text-white/70">
      <input
        type="checkbox"
        className="size-3.5 accent-violet-500"
        checked={enabled}
        onChange={(event) => {
          labStore.getState().setDiagnoseEnabled(event.target.checked);
        }}
      />
      Diagnose first
    </label>
  );
}

/**
 * Expanded, the panel is a docked column beside the canvas so it never covers cards; collapsed, it
 * is a small pill floating over the canvas corner. App renders one of each and the unused one is empty.
 */
export function MissionPanel({ variant }: { variant: 'dock' | 'pill' }) {
  const current = useMissionProgress();
  const collapsed = useLab((s) => s.missionCollapsed);
  const projectId = useLab((s) => s.project?.id);
  const inspectorOpen = useLab((s) => s.selection !== null);
  const diagnosis = useLab((s) => s.diagnosis);
  const hintsShown = useLab((s) => s.hintsShown);
  if (!current || collapsed !== (variant === 'pill')) return null;
  const { mission, progress } = current;
  const done = progress.goals.filter((goal) => goal.done).length;
  const brokenKeep = progress.goals.some((goal) => goal.keep && !goal.done);
  const Chevron = collapsed ? ChevronDown : ChevronUp;

  const tone = progress.complete
    ? 'border-emerald-500/40'
    : brokenKeep
      ? 'border-red-500/40'
      : 'border-white/10';
  const frame = collapsed
    ? `absolute right-3 top-14 z-10 rounded-xl border max-md:bottom-3 max-md:left-12 max-md:right-[4.5rem] max-md:top-auto md:w-80 ${tone} bg-[#11111a]/95 shadow-xl backdrop-blur`
    : `flex flex-col border-b border-l ${tone} bg-[#11111a] max-md:fixed max-md:inset-x-2 max-md:top-14 max-md:z-20 max-md:rounded-xl max-md:border-r max-md:border-t max-md:shadow-xl md:w-[380px] md:shrink-0 ${
        inspectorOpen ? 'max-h-[45%]' : 'min-h-0 flex-1 max-md:max-h-[60dvh]'
      }`;

  return (
    <aside aria-label="Mission" className={frame}>
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-expanded={!collapsed}
          className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left"
          onClick={() => {
            labStore.getState().setMissionCollapsed(!collapsed);
          }}
        >
          <span className="min-w-0 flex-1 text-sm font-medium">
            {mission.incident === undefined
              ? `Mission ${String(mission.number)}`
              : `Incident ${mission.incident.code}`}{' '}
            · {mission.title}
          </span>
          {diagnosis.enabled && (
            <span className="shrink-0 text-xs text-amber-200">
              Score {scoreOf(diagnosis, hintsShown)}
            </span>
          )}
          <span
            className={`flex shrink-0 items-center gap-1 text-xs ${progress.complete ? 'text-emerald-300' : brokenKeep ? 'text-red-300' : 'text-white/55'}`}
          >
            {brokenKeep && !progress.complete && (
              <TriangleAlert
                aria-label="A goal that must keep working is broken"
                className="size-3.5 text-red-400"
              />
            )}
            {progress.complete ? '✓' : `${String(done)}/${String(progress.goals.length)}`}
          </span>
          <Chevron className="size-4 shrink-0 text-white/50" />
        </button>
        <span className="pr-2">
          <HelpTip topic="missions" />
        </span>
      </div>
      {!collapsed && (
        <div key={projectId} className="min-h-0 overflow-y-auto border-t border-white/10 p-3">
          <Body mission={mission} progress={progress} />
        </div>
      )}
    </aside>
  );
}
