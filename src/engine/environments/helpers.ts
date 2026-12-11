import { NODE_NAME_PATTERN } from '../model/names';
import type {
  Environment,
  EnvironmentId,
  EnvironmentTier,
  InfraGraph,
  InfraNode,
} from '../model/types';

export function nodesIn(graph: InfraGraph, environmentId: EnvironmentId): InfraNode[] {
  return graph.nodes.filter((node) => node.environmentId === environmentId);
}

export function findNodeByName(
  graph: InfraGraph,
  environmentId: EnvironmentId,
  name: string,
): InfraNode | undefined {
  return graph.nodes.find((node) => node.environmentId === environmentId && node.name === name);
}

export function environmentOf(graph: InfraGraph, node: InfraNode): Environment | undefined {
  return graph.environments.find((environment) => environment.id === node.environmentId);
}

/** `staging/api` when the project has more than one environment, otherwise `api`. */
export function nodeLabel(graph: InfraGraph, node: InfraNode): string {
  if (graph.environments.length < 2) return node.name;
  const environment = environmentOf(graph, node);
  return environment === undefined ? node.name : `${environment.name}/${node.name}`;
}

/** Lower tier = less important; used to decide whose side a cross-environment finding is reported from. */
export const TIER_RANK: Record<EnvironmentTier, number> = {
  development: 0,
  staging: 1,
  production: 2,
};

export function validateEnvironmentName(
  name: string,
  graph: InfraGraph,
  selfId?: EnvironmentId,
): string | null {
  if (!NODE_NAME_PATTERN.test(name)) {
    return 'Name must be 1-63 characters: lower-case letters, digits and hyphens, starting with a letter and not ending with a hyphen.';
  }
  if (
    graph.environments.some((environment) => environment.name === name && environment.id !== selfId)
  ) {
    return `Another environment is already named "${name}".`;
  }
  return null;
}
