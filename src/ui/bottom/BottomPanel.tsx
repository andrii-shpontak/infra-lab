import { ChevronDown, ChevronUp } from 'lucide-react';
import { Suspense, lazy, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { labStore, useActiveEnvironment, useLab } from '../../store';
import type { BottomPanelTab } from '../../store/persistence';
import { useAudit } from '../analysis';
import { AuditPanel } from './AuditPanel';
import { scopeFindings } from './auditScope';
import { ReachabilityPanel } from './ReachabilityPanel';
import { SeverityIcon, plural } from './shared';
import { TracePanel } from './TracePanel';

const SimulatePanel = lazy(() =>
  import('../simulate/SimulatePanel').then((m) => ({ default: m.SimulatePanel })),
);
const TerminalPanel = lazy(() =>
  import('../terminal/TerminalPanel').then((m) => ({ default: m.TerminalPanel })),
);

const TABS: { id: BottomPanelTab; label: string }[] = [
  { id: 'audit', label: 'Audit' },
  { id: 'trace', label: 'Trace' },
  { id: 'reachability', label: 'Reachability' },
  { id: 'simulate', label: 'Simulate' },
  { id: 'terminal', label: 'Terminal' },
];

const HEIGHT_KEY = 'infra-lab:bottom-panel-height';
const MIN_HEIGHT = 240;

const maxHeight = (): number => Math.max(MIN_HEIGHT, Math.floor(window.innerHeight * 0.8));
const clampHeight = (value: number): number =>
  Math.min(maxHeight(), Math.max(MIN_HEIGHT, Math.round(value)));

function storedHeight(): number | null {
  const value = Number(localStorage.getItem(HEIGHT_KEY));
  return Number.isFinite(value) && value > 0 ? clampHeight(value) : null;
}

export function BottomPanel() {
  const [height, setHeight] = useState<number | null>(storedHeight);
  const hasProject = useLab((s) => s.project !== null);
  const { open, tab } = useLab((s) => s.bottomPanel);
  const active = useActiveEnvironment();
  const { visible: findings } = scopeFindings(useAudit(), active?.id ?? null, false);
  if (!hasProject) return null;

  const count = (severity: 'error' | 'warning' | 'tip'): number =>
    findings.filter((f) => f.severity === severity).length;

  const openHeight = clampHeight(height ?? (tab === 'simulate' ? 420 : 300));
  const startResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = openHeight;
    let latest = startHeight;
    const onMove = (move: PointerEvent): void => {
      latest = clampHeight(startHeight + startY - move.clientY);
      setHeight(latest);
    };
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      localStorage.setItem(HEIGHT_KEY, String(latest));
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <section
      aria-label="Analysis"
      style={open ? { height: openHeight } : undefined}
      className={`relative flex shrink-0 flex-col border-t border-white/10 bg-[#11111a] ${open ? '' : 'h-8'}`}
    >
      {open && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize panel"
          className="absolute inset-x-0 -top-1 z-10 h-2 cursor-row-resize hover:bg-violet-500/40"
          onPointerDown={startResize}
        />
      )}
      <div className="flex h-8 shrink-0 items-center gap-1 px-2">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`flex items-center gap-2 rounded px-2.5 py-1 text-xs ${
              open && tab === item.id
                ? 'bg-white/10 text-white'
                : 'text-white/55 hover:bg-white/5 hover:text-white'
            }`}
            onClick={() => {
              labStore.getState().setBottomPanel({ open: true, tab: item.id });
            }}
          >
            {item.label}
            {item.id === 'audit' && (
              <span className="flex items-center gap-2 font-mono">
                {(['error', 'warning', 'tip'] as const).map((severity) => (
                  <span
                    key={severity}
                    className="flex items-center gap-0.5"
                    title={plural(count(severity), severity)}
                  >
                    <SeverityIcon severity={severity} className="size-3.5" />
                    {count(severity)}
                  </span>
                ))}
              </span>
            )}
          </button>
        ))}
        <button
          type="button"
          aria-label={open ? 'Collapse panel' : 'Expand panel'}
          className="ml-auto rounded p-1 text-white/55 hover:bg-white/10 hover:text-white"
          onClick={() => {
            labStore.getState().setBottomPanel({ open: !open });
          }}
        >
          {open ? <ChevronDown className="size-4" /> : <ChevronUp className="size-4" />}
        </button>
      </div>
      {open && (
        <div className="min-h-0 flex-1 overflow-auto border-t border-white/10">
          {tab === 'audit' && <AuditPanel />}
          {tab === 'trace' && <TracePanel />}
          {tab === 'reachability' && <ReachabilityPanel />}
          <Suspense fallback={<div className="p-3 text-xs text-white/40">Loading…</div>}>
            {tab === 'simulate' && <SimulatePanel />}
            {tab === 'terminal' && <TerminalPanel />}
          </Suspense>
        </div>
      )}
    </section>
  );
}
