import {
  importCompose,
  importProxyConfig,
  type ProxyImportEngine,
  type HostId,
  type InfraGraph,
  type InfraNode,
  type NodeKind,
} from '../../engine';
import { createCounterRandom } from '../../engine/counterRandom';

export interface PreviewService {
  name: string;
  kind: NodeKind;
  detail: string;
}

export type ImportPreview = { error: string } | { services: PreviewService[]; notes: string[] };

function detailOf(node: InfraNode): string {
  switch (node.kind) {
    case 'database':
      return `${node.engine} ${node.version}`;
    case 'proxy':
      return node.engine;
    case 'app':
      return node.source.type === 'image' ? node.source.image : `build from ${node.source.repo}`;
  }
}

/** Runs the real import on a throwaway copy of the graph, so the preview cannot differ from the result. */
export function previewImport(
  graph: InfraGraph,
  yamlText: string,
  environmentId: string,
  hostId: HostId | null,
): ImportPreview {
  const copy = structuredClone(graph);
  const result = importCompose(copy, yamlText, environmentId, { hostId }, createCounterRandom());
  if ('error' in result) return result;
  const created = new Set(result.nodeIds);
  return {
    services: copy.nodes
      .filter((node) => created.has(node.id))
      .map((node) => ({ name: node.name, kind: node.kind, detail: detailOf(node) })),
    notes: result.notes,
  };
}

export function previewProxyImport(
  graph: InfraGraph,
  text: string,
  engine: ProxyImportEngine,
  environmentId: string,
  hostId: HostId | null,
): ImportPreview {
  const copy = structuredClone(graph);
  const result = importProxyConfig(
    copy,
    text,
    { engine, hostId, environmentId },
    createCounterRandom(),
  );
  if ('error' in result) return result;
  const created = new Set(result.nodeIds);
  return {
    services: copy.nodes
      .filter((node) => created.has(node.id))
      .map((node) => ({
        name: node.name,
        kind: node.kind,
        detail: node.kind === 'proxy' ? `${String(node.routes.length)} routes` : detailOf(node),
      })),
    notes: result.notes,
  };
}
