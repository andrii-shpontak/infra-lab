import { X } from 'lucide-react';
import { Tabs } from 'radix-ui';
import { useEffect, type ReactNode } from 'react';
import { labStore } from '../../store';
import { consumeRequestedTab, useRequestedTab } from './requestedTab';

export interface InspectorTab {
  id: string;
  label: string;
  content: ReactNode;
}

export const inspectorFrame =
  'flex shrink-0 flex-col border-white/10 bg-[#11111a] max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-30 max-md:max-h-[85dvh] max-md:rounded-t-xl max-md:border-t md:w-[380px] md:border-l';

export function CloseSheetButton() {
  return (
    <button
      type="button"
      aria-label="Close inspector"
      className="flex size-10 shrink-0 items-center justify-center rounded-md text-white/60 hover:bg-white/10 hover:text-white md:hidden"
      onClick={() => {
        labStore.getState().select(null);
      }}
    >
      <X className="size-5" />
    </button>
  );
}

export function InspectorShell({
  resetKey,
  eyebrow,
  title,
  badge,
  tabs,
}: {
  resetKey: string;
  eyebrow: string;
  title: string;
  badge?: ReactNode;
  tabs: InspectorTab[];
}) {
  const request = useRequestedTab((s) => s.request);
  const forThis = request?.target === resetKey ? request : null;
  const requested = forThis !== null && !forThis.consumed ? forThis : null;
  const requestedSeq = requested?.seq;
  useEffect(() => {
    if (requestedSeq !== undefined) consumeRequestedTab(requestedSeq);
  }, [requestedSeq]);
  return (
    <aside className={inspectorFrame}>
      <div className="flex items-center gap-2 border-b border-white/10 px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="text-xs uppercase tracking-wide text-white/40">{eyebrow}</p>
          <h2 className="flex items-center gap-2 font-mono text-base font-semibold">
            <span className="truncate">{title}</span>
            {badge}
          </h2>
        </div>
        <CloseSheetButton />
      </div>
      <Tabs.Root
        key={`${resetKey}:${String(forThis?.seq ?? 0)}`}
        defaultValue={requested?.tab ?? 'settings'}
        className="flex min-h-0 flex-1 flex-col"
      >
        <Tabs.List className="flex overflow-x-auto border-b border-white/10 px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {tabs.map((tab) => (
            <Tabs.Trigger
              key={tab.id}
              value={tab.id}
              className="shrink-0 border-b-2 border-transparent px-2 py-2 text-[13px] text-white/50 hover:text-white data-[state=active]:border-violet-500 data-[state=active]:text-white"
            >
              {tab.label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {tabs.map((tab) => (
            <Tabs.Content key={tab.id} value={tab.id}>
              {tab.content}
            </Tabs.Content>
          ))}
        </div>
      </Tabs.Root>
    </aside>
  );
}
