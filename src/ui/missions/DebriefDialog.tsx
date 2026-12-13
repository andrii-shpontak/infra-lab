import { Copy, Download } from 'lucide-react';
import { useMemo } from 'react';
import {
  buildDebrief,
  debriefMarkdown,
  describeChange,
  formatClock,
  type Debrief,
} from '../../engine/missions/debrief';
import { labStore, useLab } from '../../store';
import { buttonClass, Shell } from '../dialogs';
import { scoreOf } from './diagnosis';
import { useMission } from './useMission';

const NOT_RECORDED = 'Not recorded: this mission started before debriefs existed.';

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-white/50">{title}</h3>
      {children}
    </section>
  );
}

const muted = 'text-xs text-white/55';

function Changes({ changes }: { changes: NonNullable<Debrief['changes']> }) {
  if (changes.length === 0) return <p className={muted}>No changes to the model.</p>;
  const groups: { subject: string; lines: typeof changes }[] = [];
  for (const line of changes) {
    const last = groups.at(-1);
    if (last?.subject === line.subject) last.lines.push(line);
    else groups.push({ subject: line.subject, lines: [line] });
  }
  return (
    <ul className="space-y-2">
      {groups.map((group, index) => (
        <li key={index} className="text-xs">
          <p className="font-medium text-white/90">{group.subject}</p>
          <ul className="mt-0.5 space-y-0.5 pl-3 font-mono text-[11px] text-white/70">
            {group.lines.map((line, lineIndex) => (
              <li key={lineIndex} className="break-words">
                {describeChange(line)}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

function Body({ debrief }: { debrief: Debrief }) {
  return (
    <div className="space-y-4">
      <p className="text-xs text-white/75">
        {debrief.durationMs !== null && `Time ${formatClock(debrief.durationMs)} · `}
        {debrief.hints === 0 ? 'no hints used' : `${String(debrief.hints)} hints used`}
        {debrief.score !== null && ` · score ${String(debrief.score)}`}
      </p>
      <Section title="What was broken">
        {debrief.broken === null ? (
          <p className={muted}>{NOT_RECORDED}</p>
        ) : debrief.broken.length === 0 ? (
          <p className={muted}>Nothing: every goal already held at the start.</p>
        ) : (
          <ul className="space-y-1">
            {debrief.broken.map((goal) => (
              <li key={goal.text} className="text-xs text-white/80">
                {goal.text}
                {goal.detail !== null && <span className="text-red-300/80">: {goal.detail}</span>}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="What you changed">
        {debrief.changes === null ? (
          <p className={muted}>{NOT_RECORDED}</p>
        ) : (
          <Changes changes={debrief.changes} />
        )}
      </Section>
      <Section title="How you found it">
        {debrief.evidence.length === 0 && (
          <p className={muted}>No command or trace went from failing to passing.</p>
        )}
        <ul className="space-y-2">
          {debrief.evidence.map((pair) => (
            <li key={`${pair.kind}${pair.text}`} className="space-y-0.5 text-xs">
              <p className="break-words font-mono text-white/90">{pair.text}</p>
              <p className="break-words pl-3 font-mono text-[11px] text-red-300/90">
                before: {pair.before.firstLine ?? '(no output)'}
              </p>
              <p className="break-words pl-3 font-mono text-[11px] text-emerald-300/90">
                after: {pair.after.firstLine ?? '(no output)'}
              </p>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Timeline">
        {debrief.timeline.length === 0 && <p className={muted}>Nothing was recorded.</p>}
        <ul className="space-y-0.5">
          {debrief.timeline.map((item, index) => (
            <li
              key={index}
              className={`break-words text-[11px] ${item.ok ? 'text-white/70' : 'text-red-300/80'}`}
            >
              {item.offsetMs !== null && (
                <span className="mr-1.5 font-mono text-white/40">
                  +{formatClock(item.offsetMs)}
                </span>
              )}
              <span className="font-mono">{item.text}</span>
              {item.firstLine !== null && (
                <span className="text-white/45"> → {item.firstLine}</span>
              )}
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Lessons">
        <ul className="space-y-1.5">
          {debrief.lessons.map((lesson) => (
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
      </Section>
      {debrief.rootCauses.length > 0 && (
        <Section title="Root causes">
          <ul className="space-y-1.5">
            {debrief.rootCauses.map((cause) => (
              <li key={cause.title} className="text-xs leading-relaxed text-white/75">
                <span className="font-semibold text-white/90">{cause.title}.</span>{' '}
                {cause.explanation} <span className="text-emerald-200/80">Fix: {cause.fix}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

function download(markdown: string): void {
  const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'debrief.md';
  link.click();
  URL.revokeObjectURL(url);
}

export function DebriefDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const mission = useMission();
  const graph = useLab((s) => s.project?.graph);
  const journal = useLab((s) => s.journal);
  const missionStart = useLab((s) => s.missionStart);
  const incidentStartedAt = useLab((s) => s.incidentStartedAt);
  const completedAt = useLab((s) => s.missionCompletedAt);
  const diagnosis = useLab((s) => s.diagnosis);
  const hintsShown = useLab((s) => s.hintsShown);
  const debrief = useMemo(() => {
    if (!mission || !graph) return null;
    return buildDebrief({
      mission,
      startGraph: missionStart?.graph ?? null,
      endGraph: graph,
      journal,
      diagnosisScore: diagnosis.enabled ? scoreOf(diagnosis, hintsShown) : null,
      startedAt: missionStart?.at ?? incidentStartedAt,
      completedAt,
      hints: Math.min(hintsShown, mission.hints.length),
    });
  }, [
    mission,
    graph,
    journal,
    missionStart,
    incidentStartedAt,
    completedAt,
    diagnosis,
    hintsShown,
  ]);

  const copy = (markdown: string): void => {
    navigator.clipboard.writeText(markdown).then(
      () => {
        labStore.getState().showToast('info', 'Debrief copied as Markdown.');
      },
      () => {
        labStore.getState().showToast('error', 'Could not copy to the clipboard.');
      },
    );
  };

  const markdown = debrief === null ? '' : debriefMarkdown(debrief);
  return (
    <Shell
      open={open}
      onOpenChange={onOpenChange}
      title={debrief === null ? 'Debrief' : `Debrief: ${debrief.title}`}
      description="What broke, what you changed and how you found it."
      fullScreenOnMobile
    >
      {debrief !== null && <Body debrief={debrief} />}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={`${buttonClass} flex items-center gap-1.5`}
          onClick={() => {
            copy(markdown);
          }}
        >
          <Copy className="size-3.5" />
          Copy as Markdown
        </button>
        <button
          type="button"
          className={`${buttonClass} flex items-center gap-1.5`}
          onClick={() => {
            download(markdown);
          }}
        >
          <Download className="size-3.5" />
          Download debrief.md
        </button>
        <button
          type="button"
          className={`${buttonClass} ml-auto`}
          onClick={() => {
            onOpenChange(false);
          }}
        >
          Close
        </button>
      </div>
    </Shell>
  );
}
