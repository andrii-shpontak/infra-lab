import { Dialog } from 'radix-ui';
import { useEffect, useState, type ReactNode } from 'react';
import { MISSIONS } from '../content/missions';
import { PROJECT_TEMPLATES } from '../content/templates';
import { labStore, useLab } from '../store';
import type { ProjectSummary } from '../store/persistence';
import { inputClass } from './fields';
import { startDemo } from './demo/demoStore';
import { MissionList } from './missions/MissionList';

export function Shell({
  open,
  onOpenChange,
  title,
  description,
  dismissable = true,
  focusDialog = false,
  fullScreenOnMobile = false,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  dismissable?: boolean;
  /** Focus the dialog itself, not its first tabbable element: a help tooltip there would open on mount and cover the buttons. */
  focusDialog?: boolean;
  /** For long reading dialogs: a phone gets the whole screen instead of a small centred box. */
  fullScreenOnMobile?: boolean;
  children: ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content
          onOpenAutoFocus={(event) => {
            if (!focusDialog) return;
            event.preventDefault();
            if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
          }}
          onEscapeKeyDown={(event) => {
            if (!dismissable) event.preventDefault();
          }}
          onPointerDownOutside={(event) => {
            if (!dismissable) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (!dismissable) event.preventDefault();
          }}
          className={`fixed left-1/2 top-1/2 z-50 w-[min(92vw,34rem)] -translate-x-1/2 -translate-y-1/2 max-h-[90vh] space-y-4 overflow-y-auto rounded-xl border border-white/10 bg-[#11111a] p-5 shadow-2xl ${
            fullScreenOnMobile
              ? 'max-md:inset-0 max-md:h-dvh max-md:max-h-none max-md:w-screen max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none max-md:border-0'
              : ''
          }`}
        >
          <div className="space-y-1">
            <Dialog.Title className="text-base font-semibold">{title}</Dialog.Title>
            <Dialog.Description className="text-sm text-white/50">{description}</Dialog.Description>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export const buttonClass =
  'rounded-md border border-white/10 px-3 py-1.5 text-sm text-white/80 hover:bg-white/5 max-md:min-h-10';
export const primaryClass =
  'rounded-md bg-violet-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-violet-500 max-md:min-h-10';

export function TemplateDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const ready = useLab((s) => s.ready);
  const hasProject = useLab((s) => s.project !== null);
  // With no project open there is nothing behind the dialog, so it cannot be dismissed.
  const forced = ready && !hasProject;
  const firstMission = MISSIONS[0];
  return (
    <Shell
      open={ready && (open || forced)}
      onOpenChange={onOpenChange}
      dismissable={!forced}
      title="Start from a template"
      description="Pick a starting point. You can change everything afterwards."
    >
      {forced && firstMission && (
        <button
          type="button"
          className="w-full rounded-lg bg-violet-600 p-4 text-left hover:bg-violet-500"
          onClick={() => {
            labStore.getState().startMission(firstMission.id);
            onOpenChange(false);
          }}
        >
          <p className="text-base font-semibold text-white">Start Mission {firstMission.number}</p>
          <p className="text-sm text-white/80">
            {firstMission.title}: {firstMission.tagline}
          </p>
        </button>
      )}
      <button
        type="button"
        className="w-full rounded-lg border border-violet-400/40 p-3 text-left hover:bg-violet-500/10"
        onClick={() => {
          onOpenChange(false);
          startDemo();
        }}
      >
        <p className="text-sm font-medium text-white">Watch 60-second demo</p>
        <p className="text-xs text-white/50">
          Design, trace, break and fix a stack, no clicking needed.
        </p>
      </button>
      {forced && (
        <p className="text-xs font-semibold uppercase tracking-wide text-white/50">
          Or start from a template
        </p>
      )}
      <ul className="space-y-2">
        {PROJECT_TEMPLATES.map((template) => (
          <li key={template.id}>
            <button
              type="button"
              className="w-full rounded-lg border border-white/10 p-3 text-left hover:border-violet-500/60 hover:bg-violet-500/5"
              onClick={() => {
                labStore.getState().newProject(template.id);
                onOpenChange(false);
              }}
            >
              <p className="text-sm font-medium">{template.name}</p>
              <p className="text-xs text-white/50">{template.description}</p>
            </button>
          </li>
        ))}
      </ul>
      <MissionList
        onStart={() => {
          onOpenChange(false);
        }}
      />
    </Shell>
  );
}

export function OpenDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    labStore
      .getState()
      .listProjects()
      .then((list) => {
        if (!cancelled) setProjects(list);
      })
      .catch(() => {
        if (!cancelled) setProjects([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  return (
    <Shell
      open={open}
      onOpenChange={onOpenChange}
      title="Open project"
      description="Projects saved in this browser."
    >
      {projects === null ? (
        <p className="text-sm text-white/50">Loading…</p>
      ) : projects.length === 0 ? (
        <p className="text-sm text-white/50">No saved projects yet.</p>
      ) : (
        <ul className="max-h-72 space-y-2 overflow-y-auto">
          {projects.map((project) => (
            <li key={project.id}>
              <button
                type="button"
                className="flex w-full items-center justify-between rounded-lg border border-white/10 p-3 text-left hover:border-violet-500/60"
                onClick={() => {
                  void labStore.getState().openProject(project.id);
                  onOpenChange(false);
                }}
              >
                <span className="text-sm font-medium">{project.name}</span>
                <span className="text-xs text-white/40">
                  {new Date(project.updatedAt).toLocaleString()}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Shell>
  );
}

export function RenameDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const name = useLab((s) => s.project?.name ?? '');
  const [draft, setDraft] = useState(name);
  return (
    <Shell
      open={open}
      onOpenChange={(next) => {
        if (next) setDraft(name);
        onOpenChange(next);
      }}
      title="Rename project"
      description="The name is also used for the exported file."
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          labStore.getState().renameProject(draft);
          onOpenChange(false);
        }}
      >
        <input
          aria-label="Project name"
          className={inputClass}
          value={draft}
          onFocus={(event) => {
            event.currentTarget.select();
          }}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
        />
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
          <button type="submit" className={primaryClass} disabled={draft.trim() === ''}>
            Rename
          </button>
        </div>
      </form>
    </Shell>
  );
}

export function DeleteDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const project = useLab((s) => s.project);
  return (
    <Shell
      open={open && project !== null}
      onOpenChange={onOpenChange}
      title="Delete project"
      description={`"${project?.name ?? ''}" will be removed from this browser. Export it first if you may need it again.`}
    >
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
        <button
          type="button"
          className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-500"
          onClick={() => {
            if (project) void labStore.getState().deleteProject(project.id);
            onOpenChange(false);
          }}
        >
          Delete
        </button>
      </div>
    </Shell>
  );
}
