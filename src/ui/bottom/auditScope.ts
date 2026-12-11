import type { EnvironmentId, ScopedFinding } from '../../engine';

/** Findings with no environment are about shared infrastructure, so they belong to every environment. */
export function scopeFindings(
  findings: readonly ScopedFinding[],
  activeId: EnvironmentId | null,
  showAll: boolean,
): { visible: ScopedFinding[]; hidden: number } {
  if (showAll) return { visible: [...findings], hidden: 0 };
  const visible = findings.filter((f) => f.environmentId === null || f.environmentId === activeId);
  return { visible, hidden: findings.length - visible.length };
}
