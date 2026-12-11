import { findNodeByName } from '../environments/helpers';
import type { InfraGraph, NodeId } from '../model/types';
import { parseReferences } from '../variables/references';

export interface DependencyEdge {
  id: string;
  sourceId: NodeId;
  targetId: NodeId;
  kind: 'reference' | 'route';
  labels: string[];
}

export function deriveEdges(graph: InfraGraph): DependencyEdge[] {
  const edges = new Map<string, DependencyEdge>();

  const addLabel = (
    kind: DependencyEdge['kind'],
    sourceId: NodeId,
    targetId: NodeId,
    label: string,
  ): void => {
    const id = `${kind}:${sourceId}->${targetId}`;
    const existing = edges.get(id);
    if (!existing) {
      edges.set(id, { id, sourceId, targetId, kind, labels: [label] });
    } else if (!existing.labels.includes(label)) {
      existing.labels.push(label);
    }
  };

  for (const node of graph.nodes) {
    for (const variable of node.variables) {
      for (const ref of parseReferences(variable.value)) {
        if (ref.nodeName === null) continue;
        const target = findNodeByName(graph, node.environmentId, ref.nodeName);
        if (!target || target.id === node.id) continue;
        addLabel('reference', node.id, target.id, variable.key);
      }
    }
    if (node.kind !== 'proxy') continue;
    for (const route of node.routes) {
      if (route.targetId === node.id || !graph.nodes.some((n) => n.id === route.targetId)) {
        continue;
      }
      addLabel(
        'route',
        node.id,
        route.targetId,
        `${route.host === '' ? '*' : route.host}${route.pathPrefix}`,
      );
    }
  }
  return [...edges.values()];
}
