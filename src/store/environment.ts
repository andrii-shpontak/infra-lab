import type { Environment, InfraGraph } from '../engine';

/** The stored id can outlive its environment (undo, removal, another project), so fall back to the first. */
export function resolveEnvironment(
  graph: InfraGraph | undefined,
  id: string | null,
): Environment | null {
  if (!graph) return null;
  return graph.environments.find((e) => e.id === id) ?? graph.environments[0] ?? null;
}
