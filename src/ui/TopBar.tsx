import { Check, ChevronDown, GraduationCap, Menu, Redo2, Undo2 } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useRef } from 'react';
import { labStore, useActiveEnvironment, useLab } from '../store';
import { EnvDot } from './environments/EnvChip';
import type { View } from '../store/labStore';
import { generatedFor } from './config/generated';
import { downloadZip } from './config/zip';
import { exportProject, copyShareLink } from './projectFiles';

interface TopBarProps {
  onNewFromTemplate: () => void;
  onOpen: () => void;
  onRename: () => void;
  onDelete: () => void;
  onNewEnvironment: () => void;
  onCompare: () => void;
  onRenameEnvironment: () => void;
  onDeleteEnvironment: () => void;
  onNetworkPolicies: () => void;
  onImportCompose: () => void;
  onMissions: () => void;
}

const VIEWS: { id: View; label: string }[] = [
  { id: 'services', label: 'Services' },
  { id: 'topology', label: 'Topology' },
  { id: 'config', label: 'Config' },
];

const itemClass =
  'cursor-pointer rounded px-2.5 py-1.5 text-sm text-white/85 outline-none max-md:py-2.5 data-[disabled]:opacity-40 data-[highlighted]:bg-violet-500/20';

function EnvironmentItems({
  onNew,
  onCompare,
  onRename,
  onDelete,
  onNetworkPolicies,
}: {
  onNew: () => void;
  onCompare: () => void;
  onRename: () => void;
  onDelete: () => void;
  onNetworkPolicies: () => void;
}) {
  const environments = useLab((s) => s.project?.graph.environments);
  const active = useActiveEnvironment();
  if (!environments || !active) return null;
  const single = environments.length < 2;

  return (
    <>
      {environments.map((environment) => (
        <DropdownMenu.Item
          key={environment.id}
          className={`${itemClass} flex items-center gap-2`}
          onSelect={() => {
            labStore.getState().setActiveEnvironment(environment.id);
          }}
        >
          <EnvDot tier={environment.tier} />
          <span className="flex-1">{environment.name}</span>
          {environment.id === active.id && <Check className="size-3.5" />}
        </DropdownMenu.Item>
      ))}
      <DropdownMenu.Separator className="my-1 h-px bg-white/10" />
      <DropdownMenu.Item className={itemClass} onSelect={onNew}>
        New environment…
      </DropdownMenu.Item>
      <DropdownMenu.Item className={itemClass} disabled={single} onSelect={onCompare}>
        Compare &amp; promote…
      </DropdownMenu.Item>
      <DropdownMenu.Item className={itemClass} onSelect={onNetworkPolicies}>
        Network policies…
      </DropdownMenu.Item>
      <DropdownMenu.Item className={itemClass} onSelect={onRename}>
        Rename…
      </DropdownMenu.Item>
      <DropdownMenu.Item
        className={`${itemClass} !text-red-300`}
        disabled={single}
        title={single ? 'The last environment cannot be deleted' : undefined}
        onSelect={onDelete}
      >
        Delete…
      </DropdownMenu.Item>
    </>
  );
}

function EnvironmentMenu({
  onNew,
  onCompare,
  onRename,
  onDelete,
  onNetworkPolicies,
}: {
  onNew: () => void;
  onCompare: () => void;
  onRename: () => void;
  onDelete: () => void;
  onNetworkPolicies: () => void;
}) {
  const environments = useLab((s) => s.project?.graph.environments);
  const active = useActiveEnvironment();
  if (!environments || !active) return null;

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label="Environment"
        className="flex items-center gap-2 rounded-md border border-white/10 px-2.5 py-1 text-sm text-white/80 hover:bg-white/10"
      >
        <EnvDot tier={active.tier} />
        {active.name}
        <ChevronDown className="size-3.5" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={6}
          className="z-50 min-w-52 rounded-lg border border-white/10 bg-[#171724] p-1 shadow-xl"
        >
          <EnvironmentItems
            onNew={onNew}
            onCompare={onCompare}
            onRename={onRename}
            onDelete={onDelete}
            onNetworkPolicies={onNetworkPolicies}
          />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function TopBar({
  onNewFromTemplate,
  onOpen,
  onRename,
  onDelete,
  onNewEnvironment,
  onCompare,
  onRenameEnvironment,
  onDeleteEnvironment,
  onNetworkPolicies,
  onImportCompose,
  onMissions,
}: TopBarProps) {
  const project = useLab((s) => s.project);
  const view = useLab((s) => s.view);
  const canUndo = useLab((s) => s.history.past.length > 0);
  const canRedo = useLab((s) => s.history.future.length > 0);
  const fileInput = useRef<HTMLInputElement>(null);

  const iconButton =
    'rounded-md p-1.5 text-white/70 hover:bg-white/10 hover:text-white disabled:opacity-30 disabled:hover:bg-transparent';

  return (
    <header className="flex h-12 shrink-0 items-center gap-3 border-b border-white/10 bg-[#11111a] px-4 max-md:gap-2 max-md:px-2">
      <span className="flex items-center gap-2 text-sm font-semibold tracking-tight">
        <span className="inline-block size-2.5 rounded-sm bg-violet-500" aria-hidden="true" />
        <span className="max-md:hidden">Infra Lab</span>
      </span>
      <span className="text-white/20 max-md:hidden" aria-hidden="true">
        /
      </span>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger className="flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-sm text-white/70 hover:bg-white/10 max-md:min-h-10">
          <span className="truncate">{project?.name ?? 'No project'}</span>
          <ChevronDown className="size-3.5 shrink-0" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="start"
            sideOffset={6}
            className="z-50 min-w-48 rounded-lg border border-white/10 bg-[#171724] p-1 shadow-xl"
          >
            <DropdownMenu.Item className={itemClass} onSelect={onNewFromTemplate}>
              New from template…
            </DropdownMenu.Item>
            <DropdownMenu.Item className={itemClass} onSelect={onOpen}>
              Open…
            </DropdownMenu.Item>
            <DropdownMenu.Item className={itemClass} disabled={!project} onSelect={onRename}>
              Rename…
            </DropdownMenu.Item>
            <DropdownMenu.Separator className="my-1 h-px bg-white/10" />
            <DropdownMenu.Item
              className={itemClass}
              disabled={!project}
              onSelect={() => {
                if (project) exportProject(project);
              }}
            >
              Export JSON
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={itemClass}
              disabled={!project}
              onSelect={() => {
                if (project) downloadZip(project.name, generatedFor(project).files);
              }}
            >
              Export ZIP (configs)
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={itemClass}
              disabled={!project}
              onSelect={() => {
                if (project) copyShareLink(project);
              }}
            >
              Share link
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={itemClass}
              onSelect={() => {
                fileInput.current?.click();
              }}
            >
              Import JSON…
            </DropdownMenu.Item>
            <DropdownMenu.Item className={itemClass} disabled={!project} onSelect={onImportCompose}>
              Import config…
            </DropdownMenu.Item>
            <DropdownMenu.Separator className="my-1 h-px bg-white/10" />
            <DropdownMenu.Item
              className={`${itemClass} !text-red-300`}
              disabled={!project}
              onSelect={onDelete}
            >
              Delete…
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <input
        ref={fileInput}
        type="file"
        accept=".json,application/json"
        className="hidden"
        aria-label="Import project file"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file) return;
          file
            .text()
            .then((text) => labStore.getState().importProject(text))
            .catch(() => {
              labStore.getState().showToast('error', 'Import failed: the file could not be read.');
            });
        }}
      />
      <div className="mx-auto flex items-center gap-3 max-md:hidden">
        <EnvironmentMenu
          onNew={onNewEnvironment}
          onCompare={onCompare}
          onRename={onRenameEnvironment}
          onDelete={onDeleteEnvironment}
          onNetworkPolicies={onNetworkPolicies}
        />
        <div
          role="group"
          aria-label="View"
          className="flex rounded-md border border-white/10 p-0.5 text-sm"
        >
          {VIEWS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              aria-pressed={view === entry.id}
              className={`rounded px-3 py-1 ${
                view === entry.id ? 'bg-violet-600 text-white' : 'text-white/60 hover:text-white'
              }`}
              onClick={() => {
                labStore.getState().setView(entry.id);
              }}
            >
              {entry.label}
            </button>
          ))}
        </div>
      </div>
      <div className="flex items-center gap-1 max-md:hidden">
        <button
          type="button"
          className="mr-2 flex items-center gap-1.5 rounded-md border border-white/10 px-2.5 py-1 text-sm text-white/80 hover:bg-white/10"
          onClick={onMissions}
        >
          <GraduationCap className="size-4" />
          Missions
        </button>
        <button
          type="button"
          className={iconButton}
          title="Undo (Ctrl+Z)"
          aria-label="Undo"
          disabled={!canUndo}
          onClick={() => {
            labStore.getState().undo();
          }}
        >
          <Undo2 className="size-4" />
        </button>
        <button
          type="button"
          className={iconButton}
          title="Redo (Ctrl+Shift+Z)"
          aria-label="Redo"
          disabled={!canRedo}
          onClick={() => {
            labStore.getState().redo();
          }}
        >
          <Redo2 className="size-4" />
        </button>
      </div>
      <div className="ml-auto md:hidden">
        <DropdownMenu.Root>
          <DropdownMenu.Trigger
            aria-label="Menu"
            className="flex size-10 items-center justify-center rounded-md text-white/80 hover:bg-white/10"
          >
            <Menu className="size-5" />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="end"
              sideOffset={6}
              collisionPadding={8}
              className="z-50 max-h-[80dvh] w-64 overflow-y-auto rounded-lg border border-white/10 bg-[#171724] p-1 shadow-xl"
            >
              <DropdownMenu.Item className={itemClass} onSelect={onMissions}>
                Missions
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className={itemClass}
                disabled={!canUndo}
                onSelect={() => {
                  labStore.getState().undo();
                }}
              >
                Undo
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className={itemClass}
                disabled={!canRedo}
                onSelect={() => {
                  labStore.getState().redo();
                }}
              >
                Redo
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="my-1 h-px bg-white/10" />
              <DropdownMenu.Label className="px-2.5 py-1 text-xs text-white/40">
                View
              </DropdownMenu.Label>
              {VIEWS.map((entry) => (
                <DropdownMenu.Item
                  key={entry.id}
                  className={`${itemClass} flex items-center`}
                  onSelect={() => {
                    labStore.getState().setView(entry.id);
                  }}
                >
                  <span className="flex-1">{entry.label}</span>
                  {view === entry.id && <Check className="size-3.5" />}
                </DropdownMenu.Item>
              ))}
              <DropdownMenu.Separator className="my-1 h-px bg-white/10" />
              <DropdownMenu.Label className="px-2.5 py-1 text-xs text-white/40">
                Environment
              </DropdownMenu.Label>
              <EnvironmentItems
                onNew={onNewEnvironment}
                onCompare={onCompare}
                onRename={onRenameEnvironment}
                onDelete={onDeleteEnvironment}
                onNetworkPolicies={onNetworkPolicies}
              />
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
    </header>
  );
}
