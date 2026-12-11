import { Tabs } from 'radix-ui';
import { useEffect, type ReactNode } from 'react';
import { consumeRequestedTab, useRequestedTab } from './requestedTab';

export interface InspectorTab {
  id: string;
  label: string;
  content: ReactNode;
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
    <aside className="flex w-[380px] shrink-0 flex-col border-l border-white/10 bg-[#11111a]">
      <div className="border-b border-white/10 px-4 py-3">
        <p className="text-xs uppercase tracking-wide text-white/40">{eyebrow}</p>
        <h2 className="flex items-center gap-2 font-mono text-base font-semibold">
          <span className="truncate">{title}</span>
          {badge}
        </h2>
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
