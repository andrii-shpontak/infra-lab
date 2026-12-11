import { useMemo, useRef, useState } from 'react';
import type { HostId } from '../../engine';
import { labStore, useActiveEnvironment, useLab } from '../../store';
import { buttonClass, primaryClass, Shell } from '../dialogs';
import { Field, inputClass, Select } from '../fields';
import { previewImport } from './composePreview';

const DESIGN_ONLY = '';

export function ImportComposeDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const graph = useLab((s) => s.project?.graph);
  const environment = useActiveEnvironment();
  const [text, setText] = useState('');
  const [hostId, setHostId] = useState<HostId>(DESIGN_ONLY);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const preview = useMemo(
    () =>
      graph && environment && text.trim() !== ''
        ? previewImport(graph, text, environment.id, hostId === DESIGN_ONLY ? null : hostId)
        : null,
    [graph, environment, text, hostId],
  );
  const count = preview && 'services' in preview ? preview.services.length : 0;
  const error = submitError ?? (preview && 'error' in preview ? preview.error : null);

  const reset = (): void => {
    setText('');
    setHostId(DESIGN_ONLY);
    setSubmitError(null);
  };

  return (
    <Shell
      open={open}
      onOpenChange={(next) => {
        if (next) reset();
        onOpenChange(next);
      }}
      title="Import docker-compose.yml"
      description={`The services are added to ${environment?.name ?? 'the active environment'}. You can undo the import.`}
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          const failure = labStore
            .getState()
            .importCompose(text, hostId === DESIGN_ONLY ? null : hostId);
          if (failure === null) onOpenChange(false);
          else setSubmitError(failure);
        }}
      >
        <Field label="Compose file" help="composeImport">
          <textarea
            aria-label="Compose file"
            rows={9}
            spellCheck={false}
            placeholder="Paste the contents of docker-compose.yml"
            className={`${inputClass} resize-y font-mono text-xs`}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setSubmitError(null);
            }}
          />
          <button
            type="button"
            className="text-xs text-violet-300 underline"
            onClick={() => {
              fileInput.current?.click();
            }}
          >
            Choose a file…
          </button>
          <input
            ref={fileInput}
            type="file"
            accept=".yml,.yaml,text/yaml"
            className="hidden"
            aria-label="Compose file to import"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (!file) return;
              file
                .text()
                .then((content) => {
                  setText(content);
                  setSubmitError(null);
                })
                .catch(() => {
                  setSubmitError('The file could not be read.');
                });
            }}
          />
        </Field>
        <Field label="Place on">
          <Select
            label="Place on"
            value={hostId}
            options={[
              { value: DESIGN_ONLY, label: 'Nothing — design only' },
              ...(graph?.hosts.map((host) => ({ value: host.id, label: host.name })) ?? []),
            ]}
            onChange={setHostId}
          />
        </Field>
        {error && <p className="text-xs text-red-400">{error}</p>}
        {preview && 'services' in preview && (
          <section aria-label="Import preview" className="space-y-2">
            <h3 className="text-xs font-medium text-white/55">Will be created</h3>
            <ul className="max-h-32 space-y-1 overflow-y-auto text-xs">
              {preview.services.map((service) => (
                <li key={service.name} className="flex gap-2">
                  <span className="font-medium text-white/85">{service.name}</span>
                  <span className="text-white/40">{service.kind}</span>
                  <span className="truncate text-white/55">{service.detail}</span>
                </li>
              ))}
            </ul>
            {preview.notes.length > 0 && (
              <>
                <h3 className="text-xs font-medium text-amber-300/90">
                  Notes ({preview.notes.length})
                </h3>
                <ul className="max-h-32 list-disc space-y-1 overflow-y-auto pl-4 text-xs text-white/60">
                  {preview.notes.map((note, index) => (
                    <li key={index}>{note}</li>
                  ))}
                </ul>
              </>
            )}
          </section>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            className={buttonClass}
            onClick={() => {
              onOpenChange(false);
            }}
          >
            Cancel
          </button>
          <button type="submit" className={primaryClass} disabled={count === 0}>
            {count === 0
              ? 'Import'
              : `Import ${String(count)} ${count === 1 ? 'service' : 'services'}`}
          </button>
        </div>
      </form>
    </Shell>
  );
}
