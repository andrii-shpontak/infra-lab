import { useMemo, useRef, useState } from 'react';
import type { HostId, InfraGraph } from '../../engine';
import { labStore, useActiveEnvironment, useLab } from '../../store';
import { buttonClass, primaryClass, Shell } from '../dialogs';
import { Field, inputClass, Select } from '../fields';
import { previewImport, previewProxyImport, type ImportPreview } from './composePreview';

const DESIGN_ONLY = '';

type Format = 'compose' | 'caddy' | 'nginx';

const FORMATS: Record<
  Format,
  { label: string; field: string; placeholder: string; accept: string; unit: string }
> = {
  compose: {
    label: 'docker-compose.yml',
    field: 'Compose file',
    placeholder: 'Paste the contents of docker-compose.yml',
    accept: '.yml,.yaml,text/yaml',
    unit: 'service',
  },
  caddy: {
    label: 'Caddyfile',
    field: 'Caddyfile',
    placeholder:
      'example.com {\n\thandle /api/* {\n\t\treverse_proxy api:3000\n\t}\n\treverse_proxy web:80\n}',
    accept: '',
    unit: 'node',
  },
  nginx: {
    label: 'nginx.conf',
    field: 'nginx.conf',
    placeholder:
      'server {\n\tlisten 80;\n\tserver_name example.com;\n\tlocation /api {\n\t\tproxy_pass http://api:3000;\n\t}\n\tlocation / {\n\t\tproxy_pass http://web:80;\n\t}\n}',
    accept: '.conf,text/plain',
    unit: 'node',
  },
};

function previewFor(
  graph: InfraGraph,
  environmentId: string,
  format: Format,
  text: string,
  hostId: HostId | null,
): ImportPreview {
  return format === 'compose'
    ? previewImport(graph, text, environmentId, hostId)
    : previewProxyImport(graph, text, format, environmentId, hostId);
}

export function ImportComposeDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const graph = useLab((s) => s.project?.graph);
  const environment = useActiveEnvironment();
  const [format, setFormat] = useState<Format>('compose');
  const [text, setText] = useState('');
  const [hostId, setHostId] = useState<HostId>(DESIGN_ONLY);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const preview = useMemo(
    () =>
      graph && environment && text.trim() !== ''
        ? previewFor(graph, environment.id, format, text, hostId === DESIGN_ONLY ? null : hostId)
        : null,
    [graph, environment, format, text, hostId],
  );
  const spec = FORMATS[format];
  const count = preview && 'services' in preview ? preview.services.length : 0;
  const error = submitError ?? (preview && 'error' in preview ? preview.error : null);

  const reset = (): void => {
    setText('');
    setFormat('compose');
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
      title={`Import ${spec.label}`}
      description={`${format === 'compose' ? 'The services are' : 'The proxy is'} added to ${environment?.name ?? 'the active environment'}. You can undo the import.`}
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          const target = hostId === DESIGN_ONLY ? null : hostId;
          const actions = labStore.getState();
          const failure =
            format === 'compose'
              ? actions.importCompose(text, target)
              : actions.importProxyConfig(format, text, target);
          if (failure === null) onOpenChange(false);
          else setSubmitError(failure);
        }}
      >
        <Field label="Format">
          <Select
            label="Format"
            value={format}
            options={(Object.keys(FORMATS) as Format[]).map((value) => ({
              value,
              label: FORMATS[value].label,
            }))}
            onChange={(next) => {
              setFormat(next);
              setSubmitError(null);
            }}
          />
        </Field>
        <Field label={spec.field} help={format === 'compose' ? 'composeImport' : 'proxyImport'}>
          <textarea
            aria-label={spec.field}
            rows={9}
            spellCheck={false}
            placeholder={spec.placeholder}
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
            accept={spec.accept}
            className="hidden"
            aria-label={`${spec.field} to import`}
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
              : `Import ${String(count)} ${count === 1 ? spec.unit : `${spec.unit}s`}`}
          </button>
        </div>
      </form>
    </Shell>
  );
}
