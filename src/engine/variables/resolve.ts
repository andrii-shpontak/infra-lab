import { findNodeByName } from '../environments/helpers';
import type { InfraGraph, InfraNode, NodeId } from '../model/types';
import { builtinVariables } from './builtins';
import { parseReferences } from './references';

export type ResolveProblem =
  | { kind: 'missing-node'; ref: string }
  | { kind: 'missing-key'; ref: string }
  | { kind: 'cycle'; ref: string; path: string[] };

export interface ResolvedVariable {
  key: string;
  value: string;
  secret: boolean;
  builtin: boolean;
  problems: ResolveProblem[];
}

interface Resolution {
  value: string;
  secret: boolean;
  problems: ResolveProblem[];
}

function resolveValue(
  graph: InfraGraph,
  node: InfraNode,
  key: string,
  stack: readonly string[],
): Resolution {
  const own = [...builtinVariables(node, graph), ...node.variables].find((v) => v.key === key);
  if (!own) return { value: '', secret: false, problems: [] };

  const label = `${node.name}.${key}`;
  const nextStack = [...stack, label];
  const problems: ResolveProblem[] = [];
  let secret = own.secret;
  let value = '';
  let cursor = 0;

  for (const ref of parseReferences(own.value)) {
    value += own.value.slice(cursor, ref.start);
    cursor = ref.end;

    const target =
      ref.nodeName === null ? node : findNodeByName(graph, node.environmentId, ref.nodeName);
    if (!target) {
      problems.push({ kind: 'missing-node', ref: ref.raw });
      value += ref.raw;
      continue;
    }
    const targetLabel = `${target.name}.${ref.key}`;
    const cycleStart = nextStack.indexOf(targetLabel);
    if (cycleStart !== -1) {
      problems.push({
        kind: 'cycle',
        ref: ref.raw,
        path: [...nextStack.slice(cycleStart), targetLabel],
      });
      value += ref.raw;
      continue;
    }
    const exists = [...builtinVariables(target, graph), ...target.variables].some(
      (v) => v.key === ref.key,
    );
    if (!exists) {
      problems.push({ kind: 'missing-key', ref: ref.raw });
      value += ref.raw;
      continue;
    }
    const inner = resolveValue(graph, target, ref.key, nextStack);
    value += inner.value;
    secret ||= inner.secret;
    problems.push(...inner.problems);
  }
  value += own.value.slice(cursor);
  return { value, secret, problems };
}

export function resolveNodeVariables(graph: InfraGraph, nodeId: NodeId): ResolvedVariable[] {
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!node) return [];
  const builtins = builtinVariables(node, graph);
  return [
    ...builtins.map((v) => ({ v, builtin: true })),
    ...node.variables.map((v) => ({ v, builtin: false })),
  ].map(({ v, builtin }) => {
    const resolution = resolveValue(graph, node, v.key, []);
    return { key: v.key, builtin, ...resolution };
  });
}
