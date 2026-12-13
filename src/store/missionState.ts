import { trace, type InfraGraph, type TraceRequest } from '../engine';
import type { JournalEntry } from '../engine/missions/debrief';
import type { Mission } from '../engine/missions/types';

/** Hints are revealed one at a time and never past the last one. */
export const nextHintCount = (shown: number, total: number): number =>
  Math.min(Math.max(shown, 0) + 1, total);

/** Returns the same array when the mission is already recorded, so callers can tell nothing changed. */
export const withCompleted = (completed: readonly string[], id: string): readonly string[] =>
  completed.includes(id) ? completed : [...completed, id];

export function nextMissionAfter(missions: readonly Mission[], id: string): Mission | null {
  const index = missions.findIndex((mission) => mission.id === id);
  return index === -1 ? null : (missions[index + 1] ?? null);
}

/** Mission 6 is about environments, which only the Services view shows well. */
export const startingView = (mission: Mission): 'services' | 'topology' =>
  mission.id === 'staging' ? 'services' : 'topology';

function sourceName(graph: InfraGraph, source: TraceRequest['source']): string {
  if (source.kind === 'service') {
    return graph.nodes.find((node) => node.id === source.nodeId)?.name ?? 'service';
  }
  if (source.kind === 'host') {
    return graph.hosts.find((host) => host.id === source.hostId)?.name ?? 'host';
  }
  return source.kind;
}

/** `null` when the request cannot be traced at all, since a typo says nothing about the model. */
export function traceJournalEntry(
  graph: InfraGraph,
  request: TraceRequest,
): Omit<JournalEntry, 'at'> | null {
  const { outcome } = trace(graph, request);
  if (outcome.kind === 'invalid') return null;
  const probe = request.purpose === 'acme' ? ' (acme)' : '';
  const text = `trace${probe} ${sourceName(graph, request.source)} → ${request.target}`;
  if (outcome.kind === 'blocked')
    return { kind: 'trace', text, ok: false, firstLine: outcome.symptom };
  const name =
    outcome.target.type === 'service'
      ? graph.nodes.find((node) => node.id === outcome.target.id)?.name
      : graph.hosts.find((host) => host.id === outcome.target.id)?.name;
  return { kind: 'trace', text, ok: true, firstLine: `Reached ${name ?? outcome.target.id}` };
}
