import type { EnvironmentId, InfraGraph, InfraNode, NodeId } from './types';

export const NODE_NAME_PATTERN = /^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;
export const VARIABLE_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const RESERVED_VARIABLE_KEYS = ['HOST', 'PORT'] as const;

export function validateNodeName(
  name: string,
  graph: InfraGraph,
  environmentId: EnvironmentId,
  selfId?: NodeId,
): string | null {
  if (!NODE_NAME_PATTERN.test(name)) {
    return 'Name must be 1-63 characters: lower-case letters, digits and hyphens, starting with a letter and not ending with a hyphen.';
  }
  if (
    graph.nodes.some(
      (node) => node.environmentId === environmentId && node.name === name && node.id !== selfId,
    )
  ) {
    return `Another service is already named "${name}".`;
  }
  return null;
}

export function validateVariableKey(
  key: string,
  node: InfraNode,
  selfIndex?: number,
): string | null {
  if (!VARIABLE_KEY_PATTERN.test(key)) {
    return 'Key must start with a letter or underscore and contain only letters, digits and underscores.';
  }
  if ((RESERVED_VARIABLE_KEYS as readonly string[]).includes(key)) {
    return `${key} is provided automatically and can't be redefined.`;
  }
  if (node.variables.some((variable, index) => variable.key === key && index !== selfIndex)) {
    return `Variable "${key}" already exists on this service.`;
  }
  return null;
}

export function uniqueName(base: string, taken: readonly string[]): string {
  if (!taken.includes(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base}-${String(suffix)}`;
    if (!taken.includes(candidate)) return candidate;
  }
}
