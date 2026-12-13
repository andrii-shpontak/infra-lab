import { useMemo, useState } from 'react';
import { diffOutputs, type FileDiff, type GeneratorOutput } from '../../engine';
import { labStore, useLab } from '../../store';
import { generatedFor } from '../config/generated';
import { baseName, maskDotenv, rank } from '../config/files';
import { plural } from './shared';

const MASK = '••••••••';

// The diff is computed from masked text, so a changed secret shows only as a changed key.
const masked = (output: GeneratorOutput): GeneratorOutput => ({
  ...output,
  files: output.files.map((file) =>
    file.language === 'dotenv' ? { ...file, content: maskDotenv(file.content, MASK) } : file,
  ),
});

const STATUS_STYLE: Record<FileDiff['status'], string> = {
  added: 'text-emerald-300',
  removed: 'text-red-300',
  modified: 'text-amber-300',
};

const LINE_STYLE = {
  add: 'bg-emerald-500/15 text-emerald-100',
  del: 'bg-red-500/15 text-red-100',
  context: 'text-white/70',
};
const SIGN = { add: '+', del: '-', context: ' ' };

function Counts({ diff }: { diff: Pick<FileDiff, 'added' | 'removed'> }) {
  return (
    <span className="shrink-0 font-mono text-[11px]">
      <span className="text-emerald-300">+{diff.added}</span>{' '}
      <span className="text-red-300">−{diff.removed}</span>
    </span>
  );
}

export function ChangesPanel() {
  const project = useLab((s) => s.project);
  const base = useLab((s) => s.changesBase);
  const [chosen, setChosen] = useState<string | null>(null);
  const diffs = useMemo(
    () =>
      project && base
        ? diffOutputs(masked(generatedFor(base.project)), masked(generatedFor(project))).sort(
            (a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path),
          )
        : [],
    [project, base],
  );
  if (!project || !base) return null;

  const selected = diffs.find((d) => d.path === chosen) ?? diffs[0];
  const totals = {
    added: diffs.reduce((sum, d) => sum + d.added, 0),
    removed: diffs.reduce((sum, d) => sum + d.removed, 0),
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-3 border-b border-white/10 px-4 py-2 text-xs text-white/70">
        <span>
          Since {base.label} · {plural(diffs.length, 'file')} changed
        </span>
        <Counts diff={totals} />
        <button
          type="button"
          className="ml-auto rounded border border-white/15 px-2 py-0.5 text-white/75 hover:bg-white/10"
          onClick={() => {
            labStore.getState().resetChangesBase();
          }}
        >
          Set baseline to now
        </button>
      </div>
      {selected === undefined ? (
        <p className="p-4 text-sm text-white/50">
          No changes to generated files yet. Fix something and the real config diff shows up here.
        </p>
      ) : (
        <div className="flex min-h-0 flex-1 max-md:flex-col">
          <ul className="w-72 shrink-0 overflow-y-auto border-r border-white/10 py-1 max-md:max-h-40 max-md:w-full max-md:border-b max-md:border-r-0">
            {diffs.map((diff) => (
              <li key={diff.path}>
                <button
                  type="button"
                  title={diff.path}
                  className={`flex w-full items-center gap-2 px-3 py-1 text-left text-xs hover:bg-white/5 ${
                    diff === selected ? 'bg-white/10' : ''
                  }`}
                  onClick={() => {
                    setChosen(diff.path);
                  }}
                >
                  <span className={`shrink-0 font-mono uppercase ${STATUS_STYLE[diff.status]}`}>
                    {diff.status[0]}
                  </span>
                  <span className="min-w-0 flex-1 font-mono">
                    <span className="block break-all text-white/80">{baseName(diff.path)}</span>
                    {diff.path.includes('/') && (
                      <span className="block break-all text-[10px] text-white/40">
                        {diff.path.slice(0, diff.path.lastIndexOf('/'))}
                      </span>
                    )}
                  </span>
                  <Counts diff={diff} />
                </button>
              </li>
            ))}
          </ul>
          <div className="min-w-0 flex-1 overflow-auto py-1 font-mono text-xs">
            {selected.hunks.map((hunk) => (
              <div key={hunk.oldStart * 100000 + hunk.newStart} className="pb-2">
                <p className="bg-white/5 px-3 py-0.5 text-violet-300">
                  @@ -{hunk.oldStart},{hunk.oldCount} +{hunk.newStart},{hunk.newCount} @@
                </p>
                {hunk.lines.map((line, index) => (
                  <div key={index} className={`flex whitespace-pre ${LINE_STYLE[line.kind]}`}>
                    <span className="w-10 shrink-0 select-none pr-2 text-right text-white/30">
                      {line.oldLine}
                    </span>
                    <span className="w-10 shrink-0 select-none pr-2 text-right text-white/30">
                      {line.newLine}
                    </span>
                    <span className="select-none pr-2">{SIGN[line.kind]}</span>
                    <span>{line.text}</span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
