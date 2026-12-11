import { Dices, Eye, EyeOff, Lock, LockOpen, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  builtinVariables,
  resolveNodeVariables,
  validateVariableKey,
  type InfraNode,
  type ResolvedVariable,
} from '../../engine';
import { browserRandom, labStore, useLab } from '../../store';
import { CommitInput, Field } from '../fields';
import { HelpTip } from '../HelpTip';
import { describeProblem } from '../problems';

const MASK = '••••••';
const GENERATED_SECRET_LENGTH = 32;

function nextKey(node: InfraNode): string {
  const taken = new Set(node.variables.map((v) => v.key));
  for (let n = 1; ; n += 1) {
    const candidate = `VARIABLE_${String(n)}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function VariableRow({
  node,
  index,
  resolved,
}: {
  node: InfraNode;
  index: number;
  resolved: ResolvedVariable | undefined;
}) {
  const [revealed, setRevealed] = useState(false);
  const variable = node.variables[index];
  if (!variable) return null;
  const hidden = variable.secret && !revealed;
  const resolvedHidden = (resolved?.secret ?? variable.secret) && !revealed;
  const edit = (change: (draft: InfraNode['variables'][number]) => void): void => {
    labStore.getState().updateNode(node.id, (draft) => {
      const target = draft.variables[index];
      if (target) change(target);
    });
  };

  return (
    <li className="space-y-2 rounded-lg border border-white/10 bg-white/[0.02] p-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <CommitInput
            label="Variable key"
            mono
            value={variable.key}
            onCommit={(key) => {
              const error = validateVariableKey(key, node, index);
              if (error !== null) return error;
              edit((v) => {
                v.key = key;
              });
              return null;
            }}
          />
        </div>
        <button
          type="button"
          title={
            variable.secret ? 'Secret: click to make it plain' : 'Plain: click to make it secret'
          }
          aria-label="Toggle secret"
          className={`mt-1.5 ${variable.secret ? 'text-violet-300' : 'text-white/35 hover:text-white'}`}
          onClick={() => {
            edit((v) => {
              v.secret = !v.secret;
            });
          }}
        >
          {variable.secret ? <Lock className="size-4" /> : <LockOpen className="size-4" />}
        </button>
        {variable.secret && (
          <button
            type="button"
            title="Generate a random value"
            aria-label="Generate value"
            className="mt-1.5 text-white/35 hover:text-white"
            onClick={() => {
              edit((v) => {
                v.value = browserRandom.secret(GENERATED_SECRET_LENGTH);
              });
            }}
          >
            <Dices className="size-4" />
          </button>
        )}
        <button
          type="button"
          title={resolvedHidden ? 'Show values' : 'Hide values'}
          aria-label="Toggle visibility"
          className="mt-1.5 text-white/35 hover:text-white"
          onClick={() => {
            setRevealed(!revealed);
          }}
        >
          {resolvedHidden ? <Eye className="size-4" /> : <EyeOff className="size-4" />}
        </button>
        <button
          type="button"
          title="Delete variable"
          aria-label="Delete variable"
          className="mt-1.5 text-white/35 hover:text-red-400"
          onClick={() => {
            labStore.getState().updateNode(node.id, (draft) => {
              draft.variables.splice(index, 1);
            });
          }}
        >
          <Trash2 className="size-4" />
        </button>
      </div>
      <CommitInput
        label="Variable value"
        mono
        type={hidden ? 'password' : 'text'}
        value={variable.value}
        placeholder="value or ${{service.KEY}}"
        onCommit={(value) => {
          edit((v) => {
            v.value = value;
          });
          return null;
        }}
      />
      {resolved && resolved.value !== variable.value && (
        <p className="break-all font-mono text-xs text-white/45">
          = {resolvedHidden ? MASK : resolved.value}
        </p>
      )}
      {resolved?.problems.map((problem) => (
        <p key={describeProblem(problem)} className="text-xs text-red-400">
          {describeProblem(problem)}
        </p>
      ))}
    </li>
  );
}

export function VariablesTab({ node }: { node: InfraNode }) {
  const graph = useLab((s) => s.project?.graph);
  const resolved = useMemo(
    () => (graph ? resolveNodeVariables(graph, node.id) : []),
    [graph, node.id],
  );
  const builtins = builtinVariables(node);
  const userResolved = resolved.filter((r) => !r.builtin);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-1.5 text-xs text-white/50">
        <span>
          Reference other services with {'${{service.KEY}}'}. Values you see here are resolved.
        </span>
        <HelpTip topic="variableReferences" />
      </div>
      {builtins.length > 0 && (
        <Field label="Built-in (read-only)">
          <ul className="space-y-1">
            {builtins.map((v) => (
              <li
                key={v.key}
                className="flex justify-between gap-3 rounded-md bg-white/5 px-2.5 py-1.5 font-mono text-xs text-white/50"
              >
                <span>{v.key}</span>
                <span className="truncate">{v.value}</span>
              </li>
            ))}
          </ul>
        </Field>
      )}
      <div className="space-y-1">
        <div className="flex items-center gap-1.5 text-xs font-medium text-white/55">
          <span>Variables</span>
          <HelpTip topic="secretVariable" />
        </div>
        <ul className="space-y-2">
          {node.variables.map((_, index) => (
            <VariableRow
              // Index keys are intentional: reveal state belongs to the row position, and keys are editable.
              key={index}
              node={node}
              index={index}
              resolved={userResolved[index]}
            />
          ))}
        </ul>
      </div>
      <button
        type="button"
        className="flex w-full items-center justify-center gap-2 rounded-md border border-white/10 px-3 py-2 text-sm text-white/80 hover:bg-white/5"
        onClick={() => {
          labStore.getState().updateNode(node.id, (draft) => {
            draft.variables.push({ key: nextKey(draft), value: '', secret: false });
          });
        }}
      >
        <Plus className="size-4" />
        Add variable
      </button>
    </div>
  );
}
