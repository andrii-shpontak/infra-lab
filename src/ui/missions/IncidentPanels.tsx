import { Copy, FileDiff, RotateCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { incidentLink, parseIncidentCode } from '../../content/incidents/code';
import type { IncidentInfo } from '../../engine/missions/types';
import { labStore, useLab } from '../../store';
import { DebriefButton } from './DebriefButton';
import { scoreBreakdown, scoreOf } from './diagnosis';
import { formatDuration, randomIncidentCode } from './incidentStart';

/** Backtick spans are command output; they get a monospace look. */
function Paragraph({ text }: { text: string }) {
  return (
    <p className="text-xs leading-relaxed text-amber-100/90">
      {text.split('`').map((part, index) =>
        index % 2 === 1 ? (
          <code key={index} className="rounded bg-black/40 px-1 py-px font-mono text-[11px]">
            {part}
          </code>
        ) : (
          part
        ),
      )}
    </p>
  );
}

export function IncidentAlert({ paragraphs }: { paragraphs: readonly string[] }) {
  return (
    <div
      role="alert"
      className="space-y-1.5 rounded-md border border-red-500/40 bg-red-500/10 p-2.5 font-mono"
    >
      <p className="text-[10px] font-semibold uppercase tracking-widest text-red-300">
        Pager alert
      </p>
      {paragraphs.map((paragraph) => (
        <Paragraph key={paragraph} text={paragraph} />
      ))}
    </div>
  );
}

const smallButton =
  'flex items-center gap-1.5 rounded-md border border-white/10 px-2.5 py-1 text-xs text-white/80 hover:bg-white/5';

export function ChangesButton() {
  return (
    <button
      type="button"
      className={smallButton}
      onClick={() => {
        labStore.getState().setBottomPanel({ open: true, tab: 'changes' });
      }}
    >
      <FileDiff className="size-3.5" />
      See what changed in files
    </button>
  );
}

export function IncidentComplete({
  title,
  incident,
  goals,
}: {
  title: string;
  incident: IncidentInfo;
  goals: ReactNode;
}) {
  const startedAt = useLab((s) => s.incidentStartedAt);
  const solvedAt = useLab((s) => s.missionCompletedAt);
  const hintsShown = useLab((s) => s.hintsShown);
  const hints = Math.min(hintsShown, incident.level * 3);
  const diagnosis = useLab((s) => s.diagnosis);

  const copyLink = (): void => {
    const code = parseIncidentCode(incident.code);
    if (code === null) return;
    const link = incidentLink(code, `${location.origin}${location.pathname}`);
    navigator.clipboard.writeText(link).then(
      () => {
        labStore.getState().showToast('info', 'Incident link copied.');
      },
      () => {
        labStore.getState().showToast('error', `Could not copy the link: ${link}`);
      },
    );
  };

  return (
    <div className="space-y-3">
      <div>
        <p className="text-sm font-semibold text-emerald-300">Incident resolved</p>
        <p className="text-xs text-white/55">{title}</p>
      </div>
      <p className="text-xs text-white/75">
        {startedAt !== null && solvedAt !== null
          ? `Solved in ${formatDuration(solvedAt - startedAt)}`
          : 'Solved'}
        {' · '}
        {hints === 0 ? 'no hints used' : `${String(hints)} ${hints === 1 ? 'hint' : 'hints'} used`}
      </p>
      {diagnosis.enabled && (
        <p className="text-xs text-white/75">
          <span className="font-semibold text-amber-200">
            Score {scoreOf(diagnosis, hintsShown)}
          </span>{' '}
          ({scoreBreakdown(diagnosis, hintsShown)})
        </p>
      )}
      {goals}
      <div className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-white/50">Post-mortem</p>
        {incident.rootCauses.map((cause) => (
          <div key={cause.title} className="space-y-1 rounded-md border border-white/10 p-2">
            <p className="text-xs font-semibold text-white/90">{cause.title}</p>
            <p className="text-xs leading-relaxed text-white/70">{cause.explanation}</p>
            <p className="text-xs leading-relaxed text-emerald-200/80">
              <span className="font-semibold">Fix: </span>
              {cause.fix}{' '}
              <a
                href={cause.docsUrl}
                target="_blank"
                rel="noreferrer"
                className="text-violet-300 underline"
              >
                Docs
              </a>
            </p>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="flex items-center gap-1.5 rounded-md bg-violet-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-violet-500"
          onClick={() => {
            labStore.getState().startMission(`incident:${randomIncidentCode(incident.level)}`);
          }}
        >
          <RotateCw className="size-3.5" />
          New incident (same level)
        </button>
        <button type="button" className={smallButton} onClick={copyLink}>
          <Copy className="size-3.5" />
          Copy incident link
        </button>
        <DebriefButton />
        <ChangesButton />
      </div>
    </div>
  );
}
