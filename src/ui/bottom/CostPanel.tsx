import { useMemo } from 'react';
import {
  EUR_TO_USD,
  PRICING_PAGES,
  compareAlternatives,
  estimateCost,
  type CostLine,
} from '../../engine';
import { useLab } from '../../store';

const usd = (value: number): string =>
  `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function LineRow({ line }: { line: CostLine }) {
  return (
    <li className="flex items-baseline justify-between gap-3 py-0.5">
      <span className="text-white/75">
        {line.label}
        {line.detail !== null && <span className="ml-2 text-white/40">{line.detail}</span>}
      </span>
      <span className="font-mono">
        {line.currency === 'EUR' && (
          <span className="mr-2 text-white/40">€{line.amount.toFixed(2)}</span>
        )}
        {usd(line.usd)}
      </span>
    </li>
  );
}

export function CostPanel() {
  const graph = useLab((s) => s.project?.graph ?? null);
  const estimate = useMemo(() => (graph ? estimateCost(graph) : null), [graph]);
  const options = useMemo(() => (graph ? compareAlternatives(graph) : []), [graph]);
  if (!estimate) return null;

  return (
    <div className="space-y-5 p-4 text-xs">
      <p className="text-white/55">
        Approximate list prices, checked Dec 2026 — check the provider's pricing page. Totals are
        USD per month (730 h); EUR lines are converted at €1 = ${EUR_TO_USD}.{' '}
        {PRICING_PAGES.map((page, index) => (
          <span key={page.url}>
            {index > 0 && ', '}
            <a
              href={page.url}
              target="_blank"
              rel="noreferrer"
              className="text-violet-300 hover:underline"
            >
              {page.label}
            </a>
          </span>
        ))}
      </p>

      <section aria-label="Cost by host">
        <div className="mb-2 flex items-baseline justify-between border-b border-white/10 pb-1 text-sm">
          <h3 className="font-medium text-white">Your project</h3>
          <span className="font-mono text-white">{usd(estimate.totalUsd)} / month</span>
        </div>
        {estimate.groups.length === 0 ? (
          <p className="text-white/50">Add a server to see what it would cost.</p>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {estimate.groups.map((group) => (
              <div key={group.id} className="rounded border border-white/10 p-2.5">
                <div className="mb-1 flex justify-between font-medium text-white">
                  <span>{group.name}</span>
                  <span className="font-mono">{usd(group.totalUsd)}</span>
                </div>
                <ul>
                  {group.lines.map((line, index) => (
                    <LineRow key={`${line.label}-${String(index)}`} line={line} />
                  ))}
                </ul>
                {group.notes.map((note) => (
                  <p key={note} className="mt-1 text-white/45">
                    {note}
                  </p>
                ))}
              </div>
            ))}
          </div>
        )}
      </section>

      <section aria-label="Alternatives">
        <h3 className="mb-2 border-b border-white/10 pb-1 text-sm font-medium text-white">
          The same workload elsewhere
        </h3>
        <div className="grid gap-3 md:grid-cols-3">
          {options.map((option) => (
            <div key={option.id} className="rounded border border-white/10 p-2.5">
              <div className="flex items-baseline justify-between font-medium text-white">
                <span>{option.title}</span>
                <span className="font-mono">{usd(option.totalUsd)}</span>
              </div>
              <p className="my-1.5 text-white/65">{option.summary}</p>
              <ul>
                {option.lines.map((line, index) => (
                  <LineRow key={`${line.label}-${String(index)}`} line={line} />
                ))}
              </ul>
              {option.notes.map((note) => (
                <p key={note} className="mt-1 text-white/45">
                  {note}
                </p>
              ))}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
