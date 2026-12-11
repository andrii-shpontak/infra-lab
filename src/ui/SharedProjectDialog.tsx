import { useEffect, useState } from 'react';
import { decodeShareHash, isShareHash, type LabProject } from '../engine';
import { browserRandom, labStore, useLab } from '../store';
import { buttonClass, primaryClass, Shell } from './dialogs';

interface Incoming {
  project: LabProject;
  emptySecrets: number;
}

function clearHash(): void {
  history.replaceState(null, '', `${location.pathname}${location.search}`);
}

/** Looks at `#p=...` on load and whenever the hash changes; nothing is opened without a confirmation. */
export function SharedProjectDialog() {
  const ready = useLab((s) => s.ready);
  const [incoming, setIncoming] = useState<Incoming | null>(null);

  useEffect(() => {
    const check = (): void => {
      if (!isShareHash(location.hash)) return;
      const decoded = decodeShareHash(location.hash);
      clearHash();
      if (decoded.ok) {
        setIncoming({ project: decoded.project, emptySecrets: decoded.emptySecrets });
      } else {
        labStore.getState().showToast('error', decoded.error);
      }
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

  return (
    <Shell
      open={ready && incoming !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={`Open shared project "${incoming?.project.name ?? ''}"?`}
      description="It will be added as a new project; your current project is not changed."
    >
      <p className="text-sm text-white/65">
        Secret values are never put into share links.{' '}
        {incoming !== null && incoming.emptySecrets > 0
          ? `${String(incoming.emptySecrets)} secret ${incoming.emptySecrets === 1 ? 'variable arrives' : 'variables arrive'} empty: fill ${incoming.emptySecrets === 1 ? 'it' : 'them'} in yourself.`
          : 'This project has no secret values to fill in.'}
      </p>
      <div className="flex justify-end gap-2">
        <button type="button" className={buttonClass} onClick={close}>
          Cancel
        </button>
        <button
          type="button"
          className={primaryClass}
          onClick={() => {
            if (incoming) {
              labStore.getState().loadProject({ ...incoming.project, id: browserRandom.id() });
            }
            close();
          }}
        >
          Open as new project
        </button>
      </div>
    </Shell>
  );
}
