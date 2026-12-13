import { SlidersHorizontal } from 'lucide-react';
import { Popover } from 'radix-ui';
import { AUDIT_RULES } from '../../engine';
import { useState } from 'react';
import { labStore, useActiveEnvironment, useLab } from '../../store';
import { useAudit } from '../analysis';
import { showLocation } from '../navigation';
import { EnvChip } from '../environments/EnvChip';
import { scopeFindings } from './auditScope';
import { DocsLink, SeverityIcon, plural } from './shared';

const buttonClass =
  'rounded-md border border-white/10 px-2 py-1 text-xs text-white/75 hover:bg-white/5';

function RulesMenu() {
  const disabled = useLab((s) => s.auditDisabled);
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" className={`${buttonClass} flex items-center gap-1.5`}>
          <SlidersHorizontal className="size-3.5" />
          Rules
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          side="top"
          sideOffset={6}
          className="z-50 max-h-80 w-80 overflow-y-auto rounded-lg border border-white/10 bg-[#171724] p-2 shadow-xl"
        >
          {AUDIT_RULES.map((rule) => (
            <label
              key={rule.id}
              title={rule.rationale}
              className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm text-white/80 hover:bg-white/5"
            >
              <input
                type="checkbox"
                className="size-4 accent-violet-500"
                checked={!disabled.includes(rule.id)}
                onChange={() => {
                  labStore.getState().toggleAuditRule(rule.id);
                }}
              />
              <SeverityIcon severity={rule.severity} />
              <span className="min-w-0 flex-1">{rule.title}</span>
            </label>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function AuditPanel() {
  const all = useAudit();
  const graph = useLab((s) => s.project?.graph);
  const active = useActiveEnvironment();
  const [showAll, setShowAll] = useState(false);
  const listLocked = useLab(
    (s) => s.missionId !== null && s.diagnosis.enabled && !s.diagnosis.auditShown,
  );
  const { visible: findings, hidden } = scopeFindings(all, active?.id ?? null, showAll);
  const multiple = (graph?.environments.length ?? 0) > 1;
  const counts = { error: 0, warning: 0, tip: 0 };
  for (const finding of findings) counts[finding.severity] += 1;

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-4 border-b border-white/10 px-4 py-2 text-xs text-white/60">
        <span>{plural(counts.error, 'error')}</span>
        <span>{plural(counts.warning, 'warning')}</span>
        <span>{plural(counts.tip, 'tip')}</span>
        {multiple && (hidden > 0 || showAll) && (
          <span className="flex items-center gap-2">
            {hidden > 0 && <span>{hidden} more in other environments</span>}
            <button
              type="button"
              className={buttonClass}
              aria-pressed={showAll}
              onClick={() => {
                setShowAll(!showAll);
              }}
            >
              Show all
            </button>
          </span>
        )}
        <span className="ml-auto">
          <RulesMenu />
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {listLocked ? (
          <div className="space-y-2 p-4">
            <p className="text-sm text-white/60">
              The findings are hidden while you diagnose by tracing.
            </p>
            <button
              type="button"
              className={buttonClass}
              onClick={() => {
                labStore.getState().showAudit();
              }}
            >
              Show audit (−10)
            </button>
          </div>
        ) : findings.length === 0 ? (
          <p className="p-4 text-sm text-white/50">No problems found.</p>
        ) : (
          <ul className="divide-y divide-white/5">
            {findings.map((finding) => {
              const location = finding.at[0];
              const owner = graph?.environments.find((e) => e.id === finding.environmentId);
              return (
                <li key={`${finding.ruleId}:${finding.message}`} className="flex gap-3 px-4 py-2.5">
                  <span className="mt-0.5">
                    <SeverityIcon severity={finding.severity} />
                  </span>
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-sm text-white/90">
                      {showAll && owner && (
                        <span className="mr-2">
                          <EnvChip name={owner.name} tier={owner.tier} />
                        </span>
                      )}
                      {finding.message}
                    </p>
                    <p className="text-xs text-white/50">{finding.fix}</p>
                  </div>
                  <div className="flex shrink-0 items-start gap-2">
                    <DocsLink url={finding.docsUrl} />
                    {location && (
                      <button
                        type="button"
                        className={buttonClass}
                        onClick={() => {
                          if (finding.environmentId !== null) {
                            labStore.getState().setActiveEnvironment(finding.environmentId);
                          }
                          showLocation(location);
                        }}
                      >
                        Show
                      </button>
                    )}
                    {finding.trace && (
                      <button
                        type="button"
                        className={buttonClass}
                        onClick={() => {
                          if (finding.trace) labStore.getState().openTrace(finding.trace);
                        }}
                      >
                        Trace
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
