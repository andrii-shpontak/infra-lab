import type { TraceLocation } from '../engine';
import { labStore } from '../store';

/** Hosts, networks and DNS zones only exist in the Topology view, so selecting one switches to it. */
export function showLocation(location: TraceLocation): void {
  const store = labStore.getState();
  store.select({ type: location.type, id: location.id });
  if (location.type !== 'service' && store.view === 'services') store.setView('topology');
}
