import type { InfraGraph, InfraNode, NodeId } from '../model/types';
import { nodeLabel } from '../environments/helpers';
import { uniqueName, validateNodeName } from '../model/names';
import type { Random } from '../random';
import { parseReferences } from '../variables/references';
import { deriveEdges, type DependencyEdge } from './edges';
import { CONNECTION_VARIABLE } from './factories';

export type OperationResult = { ok: true; message: string } | { ok: false; reason: string };

const fail = (reason: string): OperationResult => ({ ok: false, reason });
const succeed = (message: string): OperationResult => ({ ok: true, message });

export function addNode(graph: InfraGraph, node: InfraNode): void {
  graph.nodes.push(node);
}

export function removeNode(graph: InfraGraph, id: NodeId): void {
  const removed = graph.nodes.find((node) => node.id === id);
  if (removed !== undefined) {
    const mine = (policy: { environmentId: string }): boolean =>
      policy.environmentId === removed.environmentId;
    graph.networkPolicies = graph.networkPolicies.filter(
      (policy) => !(mine(policy) && policy.serviceName === removed.name),
    );
    for (const policy of graph.networkPolicies.filter(mine)) {
      for (const rule of policy.ingress) {
        rule.fromServices = rule.fromServices.filter((name) => name !== removed.name);
      }
    }
  }
  graph.nodes = graph.nodes.filter((node) => node.id !== id);
  for (const node of graph.nodes) {
    if (node.kind === 'proxy') {
      node.routes = node.routes.filter((route) => route.targetId !== id);
    }
  }
}

/**
 * Adds a copy of the service under the first free `<name>-2`, `-3`, … in its
 * environment. Variables are copied as written and the copy is not placed on a
 * server. Not for immer drafts: `structuredClone` fails on them, pass a plain graph.
 */
export function duplicateNode(graph: InfraGraph, nodeId: NodeId, random: Random): NodeId {
  const source = graph.nodes.find((node) => node.id === nodeId);
  if (source === undefined) throw new Error('Service not found.');
  const taken = graph.nodes
    .filter((node) => node.environmentId === source.environmentId)
    .map((node) => node.name);
  const copy = structuredClone(source);
  copy.id = random.id();
  copy.name = uniqueName(source.name, taken);
  copy.placement = null;
  if (copy.kind === 'proxy') {
    copy.routes = copy.routes.map((route) => ({ ...route, id: random.id() }));
  }
  graph.nodes.push(copy);
  return copy.id;
}

export function renameNode(graph: InfraGraph, id: NodeId, newName: string): OperationResult {
  const node = graph.nodes.find((n) => n.id === id);
  if (!node) return fail('Service not found.');
  const error = validateNodeName(newName, graph, node.environmentId, id);
  if (error !== null) return fail(error);

  const oldName = node.name;
  if (oldName === newName) return succeed(`${oldName} already has this name.`);

  let rewritten = 0;
  for (const other of graph.nodes) {
    if (other.environmentId !== node.environmentId) continue;
    for (const variable of other.variables) {
      const refs = parseReferences(variable.value).filter((ref) => ref.nodeName === oldName);
      if (refs.length === 0) continue;
      let value = variable.value;
      for (const ref of [...refs].reverse()) {
        value = `${value.slice(0, ref.start)}\${{${newName}.${ref.key}}}${value.slice(ref.end)}`;
      }
      variable.value = value;
      rewritten += refs.length;
    }
  }
  for (const policy of graph.networkPolicies) {
    if (policy.environmentId !== node.environmentId) continue;
    if (policy.serviceName === oldName) policy.serviceName = newName;
    for (const rule of policy.ingress) {
      rule.fromServices = rule.fromServices.map((name) => (name === oldName ? newName : name));
    }
  }
  node.name = newName;
  return succeed(
    `Renamed ${oldName} to ${newName}; updated ${String(rewritten)} variable reference${rewritten === 1 ? '' : 's'}.`,
  );
}

const upperSnake = (name: string): string => name.toUpperCase().replaceAll('-', '_');

function freeKey(base: string, node: InfraNode): string {
  const taken = node.variables.map((v) => v.key);
  if (!taken.includes(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base}_${String(suffix)}`;
    if (!taken.includes(candidate)) return candidate;
  }
}

export function connect(
  graph: InfraGraph,
  sourceId: NodeId,
  targetId: NodeId,
  random: Random,
): OperationResult {
  if (sourceId === targetId) return fail("A service can't connect to itself.");
  const source = graph.nodes.find((n) => n.id === sourceId);
  const target = graph.nodes.find((n) => n.id === targetId);
  if (!source || !target) return fail('Service not found.');
  if (source.environmentId !== target.environmentId) {
    return fail(
      `${nodeLabel(graph, source)} and ${nodeLabel(graph, target)} are in different environments. Variable references resolve inside one environment, so connect services that share one.`,
    );
  }
  if (source.kind === 'database') {
    return fail(
      "Databases don't open connections to other services. Connect from the app to the database instead.",
    );
  }
  const firstListen = target.listen[0];
  if (!firstListen) {
    return fail(`${target.name} doesn't listen on any port, so nothing can connect to it.`);
  }
  const kind = source.kind === 'proxy' ? 'route' : 'reference';
  const exists = deriveEdges(graph).some(
    (edge) => edge.kind === kind && edge.sourceId === sourceId && edge.targetId === targetId,
  );
  if (exists) return fail(`${source.name} is already connected to ${target.name}.`);

  if (source.kind === 'proxy') {
    const rootTaken = source.routes.some((r) => r.host === '' && r.pathPrefix === '/');
    const pathPrefix = rootTaken ? `/${target.name}` : '/';
    source.routes.push({
      id: random.id(),
      host: '',
      pathPrefix,
      targetId,
      targetPort: firstListen.port,
    });
    return succeed(
      `${source.name} now routes ${pathPrefix} to ${target.name}:${String(firstListen.port)}`,
    );
  }

  if (target.kind === 'database') {
    const connectionKey = CONNECTION_VARIABLE[target.engine];
    const preferred = source.variables.some((v) => v.key === connectionKey)
      ? `${upperSnake(target.name)}_${connectionKey}`
      : connectionKey;
    const key = freeKey(preferred, source);
    source.variables.push({ key, value: `\${{${target.name}.${connectionKey}}}`, secret: false });
    return succeed(`Added ${key} to ${source.name}, pointing at ${target.name}.`);
  }

  const key = freeKey(`${upperSnake(target.name)}_URL`, source);
  source.variables.push({
    key,
    value: `http://\${{${target.name}.HOST}}:\${{${target.name}.PORT}}`,
    secret: false,
  });
  return succeed(`Added ${key} to ${source.name}, pointing at ${target.name}.`);
}

export function disconnect(graph: InfraGraph, edge: DependencyEdge): OperationResult {
  const source = graph.nodes.find((n) => n.id === edge.sourceId);
  const target = graph.nodes.find((n) => n.id === edge.targetId);
  if (!source || !target) return fail('Service not found.');

  if (edge.kind === 'route') {
    if (source.kind !== 'proxy') return fail(`${source.name} has no routes.`);
    const before = source.routes.length;
    source.routes = source.routes.filter((route) => route.targetId !== target.id);
    const removed = before - source.routes.length;
    if (removed === 0) return fail(`${source.name} has no routes to ${target.name}.`);
    return succeed(
      `Removed ${String(removed)} route${removed === 1 ? '' : 's'} from ${source.name} to ${target.name}.`,
    );
  }

  const removedKeys: string[] = [];
  source.variables = source.variables.filter((variable) => {
    const references = parseReferences(variable.value).some((ref) => ref.nodeName === target.name);
    if (references) removedKeys.push(variable.key);
    return !references;
  });
  if (removedKeys.length === 0) {
    return fail(`${source.name} has no variables referencing ${target.name}.`);
  }
  return succeed(`Removed ${removedKeys.join(', ')} from ${source.name}.`);
}
