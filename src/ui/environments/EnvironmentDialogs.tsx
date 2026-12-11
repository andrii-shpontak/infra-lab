import { useMemo, useState, type ReactNode } from 'react';
import {
  diffEnvironments,
  nodesIn,
  validateEnvironmentName,
  type ClonePlacement,
  type EnvChange,
  type Environment,
  type EnvironmentTier,
  type InfraGraph,
} from '../../engine';
import { labStore, useActiveEnvironment, useLab } from '../../store';
import { buttonClass, primaryClass, Shell } from '../dialogs';
import { Field, inputClass, Select } from '../fields';
import { HelpTip } from '../HelpTip';
import { NetworkPoliciesEditor } from '../inspector/NetworkPoliciesEditor';
import { defaultPair, groupByService, recommendedIds } from './compare';

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const MASK = '••••••';

const TIERS: { value: EnvironmentTier; label: string }[] = [
  { value: 'production', label: 'Production' },
  { value: 'staging', label: 'Staging' },
  { value: 'development', label: 'Development' },
];

const NOTHING = '';

function Actions({ children, onCancel }: { children: ReactNode; onCancel: () => void }) {
  return (
    <div className="flex items-center justify-end gap-2">
      <button type="button" className={buttonClass} onClick={onCancel}>
        Cancel
      </button>
      {children}
    </div>
  );
}

function serverNames(graph: InfraGraph, environmentId: string): string[] {
  const ids = new Set(nodesIn(graph, environmentId).flatMap((n) => n.placement?.hostId ?? []));
  return graph.hosts.filter((h) => ids.has(h.id)).map((h) => h.name);
}

function NewEnvironmentForm({
  graph,
  activeId,
  onDone,
}: {
  graph: InfraGraph;
  activeId: string;
  onDone: () => void;
}) {
  const [name, setName] = useState('');
  const [tier, setTier] = useState<EnvironmentTier>('staging');
  const [source, setSource] = useState(activeId);
  const [placement, setPlacement] = useState<ClonePlacement>('new-servers');
  const copying = source !== NOTHING;
  const error = name === '' ? null : validateEnvironmentName(name, graph);
  const servers = copying ? serverNames(graph, source) : [];

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        labStore.getState().createEnvironment({
          name,
          tier,
          cloneFrom: copying ? source : null,
          placement: copying ? placement : 'none',
        });
        onDone();
      }}
    >
      <Field label="Name" help="environments" error={error}>
        <input
          aria-label="Environment name"
          className={inputClass}
          value={name}
          spellCheck={false}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </Field>
      <Field label="Tier">
        <Select label="Tier" value={tier} options={TIERS} onChange={setTier} />
      </Field>
      <Field label="Copy services from">
        <Select
          label="Copy services from"
          value={source}
          options={[
            ...graph.environments.map((e) => ({ value: e.id, label: e.name })),
            { value: NOTHING, label: 'Nothing (start empty)' },
          ]}
          onChange={setSource}
        />
      </Field>
      <Field label="Deploy copies to">
        <select
          aria-label="Deploy copies to"
          className={inputClass}
          disabled={!copying}
          value={copying ? placement : 'none'}
          onChange={(event) => {
            const { value } = event.target;
            if (value === 'new-servers' || value === 'same-servers' || value === 'none') {
              setPlacement(value);
            }
          }}
        >
          <option value="new-servers">
            New servers{servers.length > 0 ? ` (copies of ${servers.join(', ')})` : ''}
          </option>
          <option value="same-servers">Same servers</option>
          <option value="none" disabled={!copying}>
            Not deployed
          </option>
        </select>
        {copying && placement === 'same-servers' && (
          <p className="flex items-start gap-1.5 text-xs text-amber-300">
            <span>Published ports and Docker networks will collide.</span>
            <HelpTip topic="environmentIsolation" />
          </p>
        )}
      </Field>
      <Actions onCancel={onDone}>
        <button type="submit" className={primaryClass} disabled={name === '' || error !== null}>
          Create
        </button>
      </Actions>
    </form>
  );
}

export function NewEnvironmentDialog({ open, onOpenChange }: DialogProps) {
  const graph = useLab((s) => s.project?.graph);
  const active = useActiveEnvironment();
  return (
    <Shell
      open={open && graph !== undefined && active !== null}
      onOpenChange={onOpenChange}
      title="New environment"
      description="Services are copied; servers, networks and DNS stay shared."
    >
      {graph && active && (
        <NewEnvironmentForm
          graph={graph}
          activeId={active.id}
          onDone={() => {
            onOpenChange(false);
          }}
        />
      )}
    </Shell>
  );
}

export function NetworkPoliciesDialog({ open, onOpenChange }: DialogProps) {
  const active = useActiveEnvironment();
  return (
    <Shell
      open={open && active !== null}
      onOpenChange={onOpenChange}
      focusDialog
      title={`Network policies · ${active?.name ?? ''}`}
      description="The namespace of an environment is open by default; a policy closes it."
    >
      {active && <NetworkPoliciesEditor environmentId={active.id} />}
    </Shell>
  );
}

export function RenameEnvironmentDialog({ open, onOpenChange }: DialogProps) {
  const graph = useLab((s) => s.project?.graph);
  const active = useActiveEnvironment();
  return (
    <Shell
      open={open && graph !== undefined && active !== null}
      onOpenChange={onOpenChange}
      title="Rename environment"
      description="Services are referred to as environment/service in findings and traces."
    >
      {graph && active && (
        <RenameForm
          graph={graph}
          environment={active}
          onDone={() => {
            onOpenChange(false);
          }}
        />
      )}
    </Shell>
  );
}

function RenameForm({
  graph,
  environment,
  onDone,
}: {
  graph: InfraGraph;
  environment: Environment;
  onDone: () => void;
}) {
  const [name, setName] = useState(environment.name);
  const error = validateEnvironmentName(name, graph, environment.id);
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        labStore.getState().renameEnvironment(environment.id, name);
        onDone();
      }}
    >
      <Field label="Name" error={error}>
        <input
          aria-label="Environment name"
          className={inputClass}
          value={name}
          spellCheck={false}
          onFocus={(event) => {
            event.currentTarget.select();
          }}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </Field>
      <Actions onCancel={onDone}>
        <button type="submit" className={primaryClass} disabled={error !== null}>
          Rename
        </button>
      </Actions>
    </form>
  );
}

export function DeleteEnvironmentDialog({ open, onOpenChange }: DialogProps) {
  const graph = useLab((s) => s.project?.graph);
  const active = useActiveEnvironment();
  const count = graph && active ? nodesIn(graph, active.id).length : 0;
  const close = (): void => {
    onOpenChange(false);
  };
  return (
    <Shell
      open={open && active !== null}
      onOpenChange={onOpenChange}
      title="Delete environment"
      description={`"${active?.name ?? ''}" and its ${String(count)} ${count === 1 ? 'service' : 'services'} will be removed. Servers stay. You can undo this.`}
    >
      <Actions onCancel={close}>
        <button
          type="button"
          className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-500"
          onClick={() => {
            if (active) labStore.getState().removeEnvironment(active.id);
            close();
          }}
        >
          Delete
        </button>
      </Actions>
    </Shell>
  );
}

function ChangeRow({
  change,
  checked,
  onToggle,
}: {
  change: EnvChange;
  checked: boolean;
  onToggle: () => void;
}) {
  const show = (value: string | null): string => (change.secret ? MASK : (value ?? '—'));
  return (
    <li className="space-y-0.5 py-1.5">
      <label
        className={`flex items-start gap-2 text-sm ${change.promotable ? 'cursor-pointer' : 'opacity-50'}`}
      >
        <input
          type="checkbox"
          className="mt-0.5 size-4 accent-violet-500"
          disabled={!change.promotable}
          checked={checked}
          onChange={onToggle}
        />
        <span className="min-w-0 flex-1">
          <span className="text-white/85">{change.label}</span>
          <span className="block break-all font-mono text-xs text-red-300/70">
            − {show(change.targetValue)}
          </span>
          <span className="block break-all font-mono text-xs text-emerald-300/80">
            + {show(change.sourceValue)}
          </span>
        </span>
      </label>
      {change.note && <p className="pl-6 text-[11px] text-white/40">{change.note}</p>}
    </li>
  );
}

function CompareBody({
  graph,
  activeId,
  onDone,
}: {
  graph: InfraGraph;
  activeId: string;
  onDone: () => void;
}) {
  const [pair, setPair] = useState(() => defaultPair(graph.environments, activeId));
  const diff = useMemo(
    () => (pair ? diffEnvironments(graph, pair.fromId, pair.toId) : null),
    [graph, pair],
  );
  const [checked, setChecked] = useState<Set<string>>(() =>
    diff ? recommendedIds(diff) : new Set(),
  );
  if (!pair || !diff) return null;

  const options = graph.environments.map((e) => ({ value: e.id, label: e.name }));
  const nameOf = (id: string): string => graph.environments.find((e) => e.id === id)?.name ?? id;
  const choose = (next: typeof pair): void => {
    setPair(next);
    setChecked(recommendedIds(diffEnvironments(graph, next.fromId, next.toId)));
  };
  const selected = diff.changes.filter((c) => c.promotable && checked.has(c.id));
  const toggle = (id: string): void => {
    const next = new Set(checked);
    if (!next.delete(id)) next.add(id);
    setChecked(next);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-end gap-3">
        <div className="flex-1">
          <Field label="From">
            <Select
              label="From"
              value={pair.fromId}
              options={options}
              onChange={(fromId) => {
                choose({ ...pair, fromId });
              }}
            />
          </Field>
        </div>
        <span className="pb-2 text-white/40" aria-hidden="true">
          →
        </span>
        <div className="flex-1">
          <Field label="To">
            <Select
              label="To"
              value={pair.toId}
              options={options}
              onChange={(toId) => {
                choose({ ...pair, toId });
              }}
            />
          </Field>
        </div>
        <span className="pb-2">
          <HelpTip topic="promote" />
        </span>
      </div>
      {diff.changes.length === 0 ? (
        <p className="text-sm text-white/55">
          {nameOf(pair.fromId)} and {nameOf(pair.toId)} are identical.
        </p>
      ) : (
        <div className="max-h-80 space-y-3 overflow-y-auto pr-1">
          {groupByService(diff.changes).map(([service, changes]) => (
            <section key={service}>
              <h3 className="font-mono text-xs font-semibold text-violet-300">{service}</h3>
              <ul className="divide-y divide-white/5">
                {changes.map((change) => (
                  <ChangeRow
                    key={change.id}
                    change={change}
                    checked={checked.has(change.id)}
                    onToggle={() => {
                      toggle(change.id);
                    }}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2">
        <button
          type="button"
          className={buttonClass}
          onClick={() => {
            setChecked(recommendedIds(diff));
          }}
        >
          Select recommended
        </button>
        <button
          type="button"
          className={buttonClass}
          onClick={() => {
            setChecked(new Set());
          }}
        >
          Clear
        </button>
        <button
          type="button"
          className={`${primaryClass} ml-auto disabled:opacity-40`}
          disabled={selected.length === 0}
          onClick={() => {
            labStore.getState().promote(
              pair.fromId,
              pair.toId,
              selected.map((c) => c.id),
            );
            onDone();
          }}
        >
          Promote {selected.length} {selected.length === 1 ? 'change' : 'changes'} to{' '}
          {nameOf(pair.toId)}
        </button>
      </div>
    </div>
  );
}

export function ComparePromoteDialog({ open, onOpenChange }: DialogProps) {
  const graph = useLab((s) => s.project?.graph);
  const active = useActiveEnvironment();
  return (
    <Shell
      open={open && graph !== undefined && active !== null}
      onOpenChange={onOpenChange}
      title="Compare & promote"
      description="Services are matched by name. Pick the differences to carry over."
    >
      {graph && active && (
        <CompareBody
          graph={graph}
          activeId={active.id}
          onDone={() => {
            onOpenChange(false);
          }}
        />
      )}
    </Shell>
  );
}
