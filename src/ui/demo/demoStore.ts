import { useEffect } from 'react';
import { create } from 'zustand';
import { labStore, useLab } from '../../store';
import type { View } from '../../store/labStore';
import type { BottomPanelState } from '../../store/persistence';

const DEMO_NAME = 'Demo';
const DEMO_HASH = '#demo';

interface Previous {
  projectId: string | null;
  view: View;
  bottomPanel: BottomPanelState;
}

interface DemoState {
  demoId: string | null;
  previous: Previous | null;
  start(): void;
  /** Back to what was open before; the Demo project is deleted. */
  exit(): Promise<void>;
  /** Another project took over (a mission or an incident); only the Demo project goes. */
  leave(): Promise<void>;
  keep(): void;
}

export const useDemo = create<DemoState>()((set, get) => {
  const reset = (): void => {
    set({ demoId: null, previous: null });
  };

  return {
    demoId: null,
    previous: null,

    start() {
      if (get().demoId !== null) return;
      const lab = labStore.getState();
      const previous: Previous = {
        projectId: lab.project?.id ?? null,
        view: lab.view,
        bottomPanel: lab.bottomPanel,
      };
      lab.newProject('multi-cloud');
      lab.renameProject(DEMO_NAME);
      const demoId = labStore.getState().project?.id ?? null;
      if (demoId !== null) set({ demoId, previous });
    },

    async exit() {
      const { demoId, previous } = get();
      reset();
      if (demoId === null) return;
      const lab = labStore.getState();
      if (lab.project?.id === demoId && previous?.projectId) {
        await lab.openProject(previous.projectId);
      }
      await labStore.getState().deleteProject(demoId);
      if (previous !== null && labStore.getState().project !== null) {
        labStore.getState().setView(previous.view);
        labStore.getState().setBottomPanel(previous.bottomPanel);
      }
    },

    async leave() {
      const { demoId } = get();
      reset();
      if (demoId !== null) await labStore.getState().deleteProject(demoId);
    },

    keep() {
      reset();
    },
  };
});

export function startDemo(): void {
  useDemo.getState().start();
}

/** `#demo` starts the demo once the last project has loaded; the hash is cleared like other links. */
export function useDemoLink(): void {
  const ready = useLab((s) => s.ready);
  useEffect(() => {
    if (!ready) return;
    const check = (): void => {
      if (location.hash !== DEMO_HASH) return;
      history.replaceState(null, '', `${location.pathname}${location.search}`);
      startDemo();
    };
    check();
    window.addEventListener('hashchange', check);
    return () => {
      window.removeEventListener('hashchange', check);
    };
  }, [ready]);
}
