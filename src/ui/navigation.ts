import type { TraceLocation } from '../engine';
import { labStore } from '../store';
import { isMobileViewport } from './useIsMobile';

/**
 * Hosts, networks and DNS zones only exist in the Topology view, so selecting one switches to it.
 * On mobile the bottom panel is full screen and would hide the inspector sheet it just opened.
 */
export function showLocation(location: TraceLocation): void {
  const store = labStore.getState();
  store.select({ type: location.type, id: location.id });
  if (location.type !== 'service' && store.view === 'services') store.setView('topology');
  if (isMobileViewport()) store.setBottomPanel({ open: false });
}
