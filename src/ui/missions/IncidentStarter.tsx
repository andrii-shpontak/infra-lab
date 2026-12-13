import { useState } from 'react';
import { formatIncidentCode, parseIncidentCode } from '../../content/incidents/code';
import { labStore } from '../../store';
import { primaryClass } from '../dialogs';
import { randomIncidentCode } from './incidentStart';

const LEVELS = [
  { level: 1, label: 'Easy', faults: '1 fault' },
  { level: 2, label: 'Medium', faults: '2 faults' },
  { level: 3, label: 'Hard', faults: '3 faults' },
] as const;

export function IncidentStarter({ onStart }: { onStart: () => void }) {
  const [text, setText] = useState('');
  const [invalid, setInvalid] = useState(false);

  const start = (code: string): void => {
    labStore.getState().startMission(`incident:${code}`);
    onStart();
  };

  return (
    <section className="space-y-2">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-white/50">Incidents</h3>
      <p className="text-xs text-white/50">
        Something is broken in a running stack. Read the alert, find the cause, fix it.
      </p>
      <div className="flex gap-2">
        {LEVELS.map(({ level, label, faults }) => (
          <button
            key={level}
            type="button"
            className="flex-1 rounded-lg border border-white/10 p-2 text-left hover:border-violet-500/60 hover:bg-violet-500/5"
            onClick={() => {
              start(randomIncidentCode(level));
            }}
          >
            <span className="block text-sm font-medium">{label}</span>
            <span className="block text-xs text-white/50">{faults}</span>
          </button>
        ))}
      </div>
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const code = parseIncidentCode(text);
          if (code === null) setInvalid(true);
          else start(formatIncidentCode(code));
        }}
      >
        <input
          type="text"
          aria-label="Incident code"
          placeholder="Incident code, e.g. k3x9a-2"
          value={text}
          className="min-w-0 flex-1 rounded-md border border-white/10 bg-black/30 px-2 py-1.5 text-sm"
          onChange={(event) => {
            setText(event.target.value);
            setInvalid(false);
          }}
        />
        <button type="submit" className={primaryClass}>
          Start
        </button>
      </form>
      {invalid && (
        <p role="alert" className="text-xs text-red-300">
          That is not an incident code. It looks like k3x9a-2: letters and digits, a dash, and a
          level from 1 to 3.
        </p>
      )}
    </section>
  );
}
