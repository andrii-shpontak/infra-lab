import { create } from 'zustand';

interface TabRequest {
  /** The inspector it is meant for: `InspectorShell`'s `resetKey`. */
  target: string;
  tab: string;
  /** Distinguishes two requests for the same tab, so asking again remounts the shell. */
  seq: number;
  /** Set once a shell opened the tab; a later mount of the same inspector starts on its default tab. */
  consumed: boolean;
}

/** Lets other parts of the UI (a mission, say) open a specific inspector tab. */
export const useRequestedTab = create<{ request: TabRequest | null }>(() => ({ request: null }));

export function requestInspectorTab(target: string, tab: string): void {
  const previous = useRequestedTab.getState().request;
  useRequestedTab.setState({
    request: { target, tab, seq: (previous?.seq ?? 0) + 1, consumed: false },
  });
}

/** Marks the request as opened; the request itself stays so the open shell keeps its remount key. */
export function consumeRequestedTab(seq: number): void {
  const { request } = useRequestedTab.getState();
  if (request === null || request.seq !== seq || request.consumed) return;
  useRequestedTab.setState({ request: { ...request, consumed: true } });
}
