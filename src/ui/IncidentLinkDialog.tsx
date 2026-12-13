import { useEffect, useState } from 'react';
import {
  formatIncidentCode,
  incidentFromHash,
  isIncidentHash,
  type IncidentCode,
} from '../content/incidents/code';
import { labStore, useLab } from '../store';
import { buttonClass, primaryClass, Shell } from './dialogs';

function clearHash(): void {
  history.replaceState(null, '', `${location.pathname}${location.search}`);
}

/** Looks at `#incident=...` on load and whenever the hash changes; nothing starts without a confirmation. */
export function IncidentLinkDialog() {
  const ready = useLab((s) => s.ready);
  const [incoming, setIncoming] = useState<IncidentCode | null>(null);

  useEffect(() => {
    const check = (): void => {
      if (!isIncidentHash(location.hash)) return;
      const code = incidentFromHash(location.hash);
      clearHash();
      if (code === null) labStore.getState().showToast('error', 'That incident link is not valid.');
      else setIncoming(code);
    };
    check();
    window.addEventListener('hashchange', check);
    return () => {
      window.removeEventListener('hashchange', check);
    };
  }, []);

  const close = (): void => {
    setIncoming(null);
  };
  const code = incoming === null ? '' : formatIncidentCode(incoming);

  return (
    <Shell
      open={ready && incoming !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={`Start incident ${code}?`}
      description="It starts as a new project; your current project is not changed."
    >
      <p className="text-sm text-white/65">
        The same code always gives the same incident, so you can compare notes with whoever sent the
        link.
      </p>
      <div className="flex justify-end gap-2">
        <button type="button" className={buttonClass} onClick={close}>
          Cancel
        </button>
        <button
          type="button"
          className={primaryClass}
          onClick={() => {
            labStore.getState().startMission(`incident:${code}`);
            close();
          }}
        >
          Start incident
        </button>
      </div>
    </Shell>
  );
}
