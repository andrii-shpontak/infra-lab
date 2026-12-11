import {
  ChevronDown,
  ChevronUp,
  Circle,
  CircleCheck,
  Database,
  Lightbulb,
  TriangleAlert,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { MISSIONS } from '../../content/missions';
import type { Mission, MissionProgress } from '../../engine/missions/types';
import { labStore, useLab } from '../../store';
import { nextMissionAfter } from '../../store/missionState';
import { HelpTip } from '../HelpTip';
import { requestInspectorTab } from '../inspector/requestedTab';
import { useMissionProgress } from './useMission';

/** Records the first completion even while the panel is hidden, e.g. in the Config view. */
export function MissionTracker() {
  const current = useMissionProgress();
  const missionId = current?.mission.id;
  const title = current?.mission.title;
  const complete = current?.progress.complete === true;
  useEffect(() => {
    if (!complete || missionId === undefined) return;
    if (labStore.getState().recordMissionComplete(missionId)) {
      labStore.getState().showToast('info', `Mission complete: ${title ?? missionId}`);
    }
  }, [complete, missionId, title]);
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

function Complete({ mission, progress }: { mission: Mission; progress: MissionProgress }) {
  const next = nextMissionAfter(MISSIONS, mission.id);
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <CompleteBadge />
        <div>
          <p className="text-sm font-semibold text-emerald-300">Mission complete</p>
          <p className="text-xs text-white/55">{mission.title}</p>
        </div>
      </div>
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
              {!goal.done && goal.detail !== null && (
                <p className={`text-[11px] ${broken ? 'text-red-300/80' : 'text-white/45'}`}>
                  {goal.detail}
                </p>
              )}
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
  const total = mission.hints.length;
  const shown = Math.min(hintsShown, total);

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
          Brief
          {briefOpen ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
        </button>
        {briefOpen &&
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
            ? 'Hint'
            : `Next hint (${String(shown + 1)} of ${String(total)})`}
      </button>
      <TrySqlButton mission={mission} />
    </div>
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
    ? `absolute right-3 top-14 z-10 w-80 rounded-xl border ${tone} bg-[#11111a]/95 shadow-xl backdrop-blur`
    : `flex w-[380px] shrink-0 flex-col border-b border-l ${tone} bg-[#11111a] ${
        inspectorOpen ? 'max-h-[45%]' : 'min-h-0 flex-1'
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
            Mission {mission.number} · {mission.title}
          </span>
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
