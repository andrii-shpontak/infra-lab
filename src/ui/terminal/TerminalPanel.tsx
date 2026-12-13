import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { runCommand, type TerminalContext } from '../../engine';
import { labStore, useActiveEnvironment, useLab } from '../../store';
import { inputClass } from '../fields';
import { simStore } from '../simulate/simStore';
import { useTerminal, type TerminalEntry } from './terminalStore';

const LAPTOP = 'laptop';

const MAX_FIRST_LINE = 160;

/**
 * Comment lines (`# why:` notes) come after the real output, so they are not the headline.
 * A long successful output opens with a table header that says nothing about the result.
 */
function firstLineOf(output: string, ok: boolean): string | undefined {
  const lines = output.split('\n').map((line) => line.trim());
  const content = lines.filter((l) => l !== '' && !l.startsWith('#'));
  if (ok && content.length > 2) return undefined;
  const line = content[0] ?? lines.find((l) => l !== '');
  return line?.slice(0, MAX_FIRST_LINE);
}

function Output({ entry }: { entry: TerminalEntry }) {
  const { result } = entry;
  const lines = result.output === '' ? [] : result.output.split('\n');
  const trace = result.failure?.trace ?? null;
  return (
    <div className="mb-2">
      <p className="text-emerald-300/90">
        {entry.prompt} <span className="text-white/90">{entry.command}</span>
      </p>
      {lines.map((line, index) => (
        <p
          key={index}
          className={`whitespace-pre-wrap break-words ${
            line.startsWith('# why:')
              ? 'text-amber-300'
              : line.startsWith('#')
                ? 'text-white/45'
                : 'text-white/80'
          }`}
        >
          {line === '' ? ' ' : line}
        </p>
      ))}
      {trace !== null && (
        <button
          type="button"
          className="mt-1 rounded border border-violet-400/40 px-2 py-0.5 font-sans text-[11px] text-violet-300 hover:bg-violet-500/10"
          onClick={() => {
            labStore.getState().openTrace(trace);
          }}
        >
          Show in trace
        </button>
      )}
    </div>
  );
}

export function TerminalPanel() {
  const project = useLab((s) => s.project);
  const laptopIp = useLab((s) => s.laptopIp);
  const environment = useActiveEnvironment();
  const place = useTerminal((s) => s.place);
  const screens = useTerminal((s) => s.screens);
  const histories = useTerminal((s) => s.histories);
  const [draft, setDraft] = useState('');
  const [cursor, setCursor] = useState<number | null>(null);
  const screenEnd = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const hosts = project?.graph.hosts.filter(
    (host) => host.kind === 'server' || host.kind === 'kubernetes-cluster',
  );
  const host = place.startsWith('host:')
    ? hosts?.find((candidate) => `host:${candidate.id}` === place)
    : undefined;
  const effective = host === undefined ? LAPTOP : place;
  const key = `${project?.id ?? ''}:${effective}`;
  const entries = screens[key] ?? [];
  const history = histories[key] ?? [];

  useEffect(() => {
    screenEnd.current?.scrollIntoView({ block: 'end' });
  }, [entries.length, key]);

  if (!project || !hosts) return null;
  const prompt = host === undefined ? 'you@laptop:~$' : `root@${host.name}:~#`;

  const submit = (): void => {
    const context: TerminalContext = {
      project,
      vantage: host === undefined ? { kind: 'laptop' } : { kind: 'host', hostId: host.id },
      laptopIp,
      environmentId: environment?.id ?? null,
      simEvents: simStore.getState().events,
    };
    const result = runCommand(context, draft);
    useTerminal.getState().run(key, prompt, draft, result);
    if (draft.trim() !== '' && !result.clear) {
      labStore.getState().recordJournal({
        kind: 'command',
        text: `${host === undefined ? 'laptop' : host.name}$ ${draft.trim()}`,
        ok: result.failure === null,
        firstLine: firstLineOf(result.output, result.failure === null),
      });
    }
    setDraft('');
    setCursor(null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submit();
    } else if (event.key === 'ArrowUp' && history.length > 0) {
      event.preventDefault();
      const next = cursor === null ? history.length - 1 : Math.max(0, cursor - 1);
      setCursor(next);
      setDraft(history[next] ?? '');
    } else if (event.key === 'ArrowDown' && cursor !== null) {
      event.preventDefault();
      const next = cursor + 1;
      setCursor(next < history.length ? next : null);
      setDraft(next < history.length ? (history[next] ?? '') : '');
    } else if (event.key === 'l' && event.ctrlKey) {
      event.preventDefault();
      useTerminal.getState().run(key, prompt, 'clear', { output: '', failure: null, clear: true });
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-white/10 px-3 py-1.5 max-md:flex-wrap">
        <label className="flex items-center gap-2 text-xs text-white/55">
          Host
          <select
            aria-label="Terminal host"
            className={`${inputClass} !w-auto !py-0.5 text-xs`}
            value={effective}
            onChange={(event) => {
              useTerminal.getState().setPlace(event.target.value);
              setCursor(null);
              setDraft('');
            }}
          >
            <option value={LAPTOP}>my laptop</option>
            {hosts.map((candidate) => (
              <option key={candidate.id} value={`host:${candidate.id}`}>
                {candidate.name}
              </option>
            ))}
          </select>
        </label>
        <span className="text-xs text-white/35">
          Simulated shell: answers come from the model, like the Trace panel. Type help.
        </span>
      </div>
      <div
        className="min-h-0 flex-1 overflow-y-auto bg-[#0b0b12] px-3 py-2 font-mono text-xs leading-relaxed"
        onClick={() => {
          input.current?.focus();
        }}
      >
        {entries.length === 0 && (
          <p className="mb-2 text-white/40">
            Try: curl -v https://&lt;your domain&gt;/, dig &lt;name&gt;, help
          </p>
        )}
        {entries.map((entry) => (
          <Output key={entry.id} entry={entry} />
        ))}
        <div className="flex items-center gap-2">
          <span className="shrink-0 text-emerald-300/90">{prompt}</span>
          <input
            ref={input}
            aria-label="Terminal input"
            className="min-w-0 flex-1 bg-transparent text-white outline-none"
            value={draft}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            onChange={(event) => {
              setDraft(event.target.value);
              setCursor(null);
            }}
            onKeyDown={onKeyDown}
          />
        </div>
        <div ref={screenEnd} />
      </div>
    </div>
  );
}
