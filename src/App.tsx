import { ReactFlowProvider } from '@xyflow/react';
import { Plus } from 'lucide-react';
import { Tooltip } from 'radix-ui';
import { Suspense, lazy, useEffect, useState } from 'react';
import { labStore, browserPersistence, useLab } from './store';
import { startAutosave, type View } from './store/labStore';
import { AddPanel } from './ui/AddPanel';
import { BottomPanel } from './ui/bottom/BottomPanel';
import { Canvas } from './ui/Canvas';
import { ImportComposeDialog } from './ui/config/ImportComposeDialog';
import { useDemo, useDemoLink } from './ui/demo/demoStore';
import { DeleteDialog, OpenDialog, RenameDialog, TemplateDialog } from './ui/dialogs';
import {
  ComparePromoteDialog,
  DeleteEnvironmentDialog,
  NetworkPoliciesDialog,
  NewEnvironmentDialog,
  RenameEnvironmentDialog,
} from './ui/environments/EnvironmentDialogs';
import { Inspector } from './ui/inspector/Inspector';
import { MissionPanel, MissionTracker } from './ui/missions/MissionPanel';
import { MissionsDialog } from './ui/missions/MissionsDialog';
import { IncidentLinkDialog } from './ui/IncidentLinkDialog';
import { SharedProjectDialog } from './ui/SharedProjectDialog';
import { ToastHost } from './ui/Toast';
import { TopBar } from './ui/TopBar';
import { useSimulationLoop } from './ui/simulate/useSimulationLoop';
import { useHotkeys } from './ui/useHotkeys';
import { useEscape } from './ui/useEscape';
import { useIsMobile } from './ui/useIsMobile';

const ConfigView = lazy(() =>
  import('./ui/config/ConfigView').then((m) => ({ default: m.ConfigView })),
);
const TopologyCanvas = lazy(() =>
  import('./ui/topology/TopologyCanvas').then((m) => ({ default: m.TopologyCanvas })),
);

const DemoPlayer = lazy(() => import('./ui/demo/DemoPlayer'));

function ViewFallback() {
  return <div className="p-4 text-xs text-white/40">Loading…</div>;
}

export default function App() {
  const projectId = useLab((s) => s.project?.id);
  const view = useLab((s) => s.view);
  const demoId = useDemo((s) => s.demoId);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [openOpen, setOpenOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [newEnvOpen, setNewEnvOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [renameEnvOpen, setRenameEnvOpen] = useState(false);
  const [deleteEnvOpen, setDeleteEnvOpen] = useState(false);
  const [policiesOpen, setPoliciesOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [missionsOpen, setMissionsOpen] = useState(false);
  const [addOpenFor, setAddOpenFor] = useState<View | null>(null);
  const addOpen = addOpenFor === view;
  const mobile = useIsMobile();

  useEscape(mobile && addOpen, () => {
    setAddOpenFor(null);
  });
  useHotkeys();
  useSimulationLoop();
  useDemoLink();

  useEffect(() => {
    const stopAutosave = startAutosave(labStore, browserPersistence);
    const flushOnHide = (): void => {
      stopAutosave();
    };
    void labStore.getState().init();
    return flushOnHide;
  }, []);

  return (
    <Tooltip.Provider>
      <ReactFlowProvider>
        <div className="flex h-full flex-col">
          <TopBar
            onNewFromTemplate={() => {
              setTemplatesOpen(true);
            }}
            onOpen={() => {
              setOpenOpen(true);
            }}
            onRename={() => {
              setRenameOpen(true);
            }}
            onDelete={() => {
              setDeleteOpen(true);
            }}
            onNewEnvironment={() => {
              setNewEnvOpen(true);
            }}
            onCompare={() => {
              setCompareOpen(true);
            }}
            onRenameEnvironment={() => {
              setRenameEnvOpen(true);
            }}
            onDeleteEnvironment={() => {
              setDeleteEnvOpen(true);
            }}
            onNetworkPolicies={() => {
              setPoliciesOpen(true);
            }}
            onImportCompose={() => {
              setImportOpen(true);
            }}
            onMissions={() => {
              setMissionsOpen(true);
            }}
          />
          <div className="flex min-h-0 flex-1">
            {mobile && addOpen && view !== 'config' && (
              <div
                aria-hidden="true"
                className="fixed inset-0 z-20 bg-black/40"
                onClick={() => {
                  setAddOpenFor(null);
                }}
              />
            )}
            {view !== 'config' && (!mobile || addOpen) && (
              <AddPanel
                onClose={() => {
                  setAddOpenFor(null);
                }}
              />
            )}
            <div className="flex min-w-0 flex-1 flex-col">
              <main className="relative min-h-0 flex-1">
                <Suspense fallback={<ViewFallback />}>
                  {view === 'services' ? (
                    <Canvas
                      key={projectId}
                      onOpenTemplates={() => {
                        setTemplatesOpen(true);
                      }}
                    />
                  ) : view === 'topology' ? (
                    <ReactFlowProvider>
                      <TopologyCanvas key={projectId} />
                    </ReactFlowProvider>
                  ) : (
                    <ConfigView key={projectId} />
                  )}
                </Suspense>
                {view !== 'config' && <MissionPanel variant="pill" />}
                {mobile && view !== 'config' && (
                  <button
                    type="button"
                    aria-label="Add"
                    className="absolute bottom-3 right-3 z-10 flex size-12 items-center justify-center rounded-full bg-violet-600 text-white shadow-xl hover:bg-violet-500"
                    onClick={() => {
                      setAddOpenFor(view);
                    }}
                  >
                    <Plus className="size-6" />
                  </button>
                )}
              </main>
              <BottomPanel />
            </div>
            <div className="flex min-h-0 flex-col">
              {view !== 'config' && <MissionPanel variant="dock" />}
              <div className="flex min-h-0 flex-1 flex-col empty:hidden [&>aside]:min-h-0 [&>aside]:flex-1">
                <Inspector />
              </div>
            </div>
          </div>
        </div>
        <TemplateDialog open={templatesOpen} onOpenChange={setTemplatesOpen} />
        <OpenDialog open={openOpen} onOpenChange={setOpenOpen} />
        <RenameDialog open={renameOpen} onOpenChange={setRenameOpen} />
        <DeleteDialog open={deleteOpen} onOpenChange={setDeleteOpen} />
        <NewEnvironmentDialog open={newEnvOpen} onOpenChange={setNewEnvOpen} />
        <ComparePromoteDialog open={compareOpen} onOpenChange={setCompareOpen} />
        <RenameEnvironmentDialog open={renameEnvOpen} onOpenChange={setRenameEnvOpen} />
        <DeleteEnvironmentDialog open={deleteEnvOpen} onOpenChange={setDeleteEnvOpen} />
        <NetworkPoliciesDialog open={policiesOpen} onOpenChange={setPoliciesOpen} />
        <ImportComposeDialog open={importOpen} onOpenChange={setImportOpen} />
        <MissionsDialog open={missionsOpen} onOpenChange={setMissionsOpen} />
        <SharedProjectDialog />
        <IncidentLinkDialog />
        {demoId !== null && (
          <Suspense fallback={null}>
            <DemoPlayer key={demoId} />
          </Suspense>
        )}
        <MissionTracker />
        <ToastHost />
      </ReactFlowProvider>
    </Tooltip.Provider>
  );
}
