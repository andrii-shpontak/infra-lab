import { Copy } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { HelpTopic } from '../content/help';
import { labStore } from '../store';
import { HelpTip } from './HelpTip';

export const inputClass =
  'w-full rounded-md border border-white/10 bg-[#0b0b12] px-2.5 py-1.5 text-sm text-white outline-none placeholder:text-white/25 focus:border-violet-500 disabled:text-white/40';

export function Field({
  label,
  help,
  error,
  children,
}: {
  label: string;
  help?: HelpTopic;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5 text-xs font-medium text-white/55">
        <span>{label}</span>
        {help && <HelpTip topic={help} />}
      </div>
      {children}
      {error && <p className="text-xs text-red-400">{error}</p>}
    </div>
  );
}

interface CommitInputProps {
  value: string;
  /** Return an error text to reject the edit, or null once it has been applied. */
  onCommit: (next: string) => string | null;
  type?: 'text' | 'password';
  placeholder?: string;
  label: string;
  mono?: boolean;
  disabled?: boolean;
}

/** Edits stay local until blur or Enter so each undo step is a whole edit, not a keystroke. */
export function CommitInput({
  value,
  onCommit,
  type = 'text',
  placeholder,
  label,
  mono,
  disabled,
}: CommitInputProps) {
  const [draft, setDraft] = useState(value);
  const [seen, setSeen] = useState(value);
  const [error, setError] = useState<string | null>(null);
  if (seen !== value) {
    setSeen(value);
    setDraft(value);
    setError(null);
  }

  const commit = (): void => {
    if (draft === value) {
      setError(null);
      return;
    }
    setError(onCommit(draft));
  };

  return (
    <div className="space-y-1">
      <input
        aria-label={label}
        type={type}
        value={draft}
        placeholder={placeholder}
        spellCheck={false}
        disabled={disabled}
        className={`${inputClass} ${mono ? 'font-mono text-xs' : ''} ${error ? 'border-red-500/70' : ''}`}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') {
            setDraft(value);
            setError(null);
          }
        }}
      />
      {error && <p className="text-xs text-red-400">{error}</p>}
    </div>
  );
}

interface NumberInputProps {
  value: number;
  onCommit: (next: number) => void;
  min: number;
  max: number;
  integer?: boolean;
  label: string;
  /** Shown instead of the number while the input is disabled. */
  displayValue?: string;
  disabled?: boolean;
}

export function NumberInput({
  value,
  onCommit,
  min,
  max,
  integer = true,
  label,
  displayValue,
  disabled,
}: NumberInputProps) {
  return (
    <CommitInput
      label={label}
      value={displayValue ?? String(value)}
      disabled={disabled}
      onCommit={(raw) => {
        const parsed = Number(raw);
        if (
          raw.trim() === '' ||
          !Number.isFinite(parsed) ||
          (integer && !Number.isInteger(parsed))
        ) {
          return integer ? 'Enter a whole number.' : 'Enter a number.';
        }
        if (parsed < min || parsed > max)
          return `Must be between ${String(min)} and ${String(max)}.`;
        onCommit(parsed);
        return null;
      }}
    />
  );
}

export function Select<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (next: T) => void;
  label: string;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      className={inputClass}
      onChange={(event) => {
        const next = options.find((o) => o.value === event.target.value);
        if (next) onChange(next.value);
      }}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-sm text-white/80">
      <input
        type="checkbox"
        checked={checked}
        className="size-4 accent-violet-500"
        onChange={(event) => {
          onChange(event.target.checked);
        }}
      />
      {label}
    </label>
  );
}

/** A read-only name with a button that copies it, such as an endpoint or a tunnel address. */
export function CopyableValue({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex items-center gap-2 rounded-md border border-white/10 bg-white/5 px-2.5 py-1.5">
      <span className="min-w-0 flex-1 break-all font-mono text-xs text-white/70">{value}</span>
      <button
        type="button"
        title={`Copy ${label}`}
        aria-label={`Copy ${label}`}
        className="shrink-0 text-white/45 hover:text-violet-300"
        onClick={() => {
          navigator.clipboard.writeText(value).then(
            () => {
              labStore.getState().showToast('info', `Copied the ${label}.`);
            },
            () => {
              labStore
                .getState()
                .showToast('error', 'Copy failed: the browser blocked clipboard access.');
            },
          );
        }}
      >
        <Copy className="size-3.5" />
      </button>
    </div>
  );
}
