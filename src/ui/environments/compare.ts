import type { EnvChange, EnvDiff, Environment, EnvironmentId } from '../../engine';

export interface ComparePair {
  fromId: EnvironmentId;
  toId: EnvironmentId;
}

/** From the active environment into production, or into the first other one when production is active. */
export function defaultPair(
  environments: readonly Environment[],
  activeId: EnvironmentId,
): ComparePair | null {
  const from = environments.find((e) => e.id === activeId) ?? environments[0];
  if (!from) return null;
  const production = environments.find((e) => e.tier === 'production' && e.id !== from.id);
  const to = production ?? environments.find((e) => e.id !== from.id);
  return to ? { fromId: from.id, toId: to.id } : null;
}

export function recommendedIds(diff: EnvDiff): Set<string> {
  return new Set(diff.changes.filter((c) => c.promotable && c.recommended).map((c) => c.id));
}

export function groupByService(changes: readonly EnvChange[]): [string, EnvChange[]][] {
  const groups = new Map<string, EnvChange[]>();
  for (const change of changes) {
    groups.set(change.nodeName, [...(groups.get(change.nodeName) ?? []), change]);
  }
  return [...groups];
}
