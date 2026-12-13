import { removeNode } from '../graph/operations';
import type { InfraGraph, InfraNode, ProxyRoute } from '../model/types';
import type { Random } from '../random';
import { diffEnvironments } from './diff';
import { findNodeByName } from './helpers';
import type { EnvChange, PromoteResult } from './types';

/**
 * Applies the chosen changes of `diffEnvironments(source, target)` to the
 * target. Changes that aren't promotable or no longer exist are ignored, so a
 * stale selection can't do more than the diff allows.
 */
export function promoteChanges(
  graph: InfraGraph,
  sourceId: string,
  targetId: string,
  changeIds: readonly string[],
  random: Random,
): PromoteResult {
  const targetName = graph.environments.find((e) => e.id === targetId)?.name ?? targetId;
  const chosen = diffEnvironments(graph, sourceId, targetId).changes.filter(
    (change) => change.promotable && changeIds.includes(change.id),
  );
  const result: PromoteResult = { applied: 0, notes: [] };
  const label = (name: string): string => `${targetName}/${name}`;

  const mapRoutes = (routes: readonly ProxyRoute[]): ProxyRoute[] =>
    routes.flatMap((route) => {
      const wanted = graph.nodes.find((node) => node.id === route.targetId);
      const mapped =
        wanted === undefined ? undefined : findNodeByName(graph, targetId, wanted.name);
      if (mapped === undefined) {
        result.notes.push(
          `Skipped route ${route.host === '' ? '*' : route.host}${route.pathPrefix}: ${targetName} has no service named ${wanted?.name ?? route.targetId}.`,
        );
        return [];
      }
      return [{ ...route, id: random.id(), targetId: mapped.id }];
    });

  const added: { copy: InfraNode; source: InfraNode }[] = [];
  for (const change of chosen.filter((c) => c.kind === 'add-node')) {
    const source = findNodeByName(graph, sourceId, change.nodeName);
    if (source === undefined) continue;
    const copy: InfraNode = structuredClone(source);
    copy.id = random.id();
    copy.environmentId = targetId;
    copy.placement = null;
    for (const variable of copy.variables) if (variable.secret) variable.value = '';
    graph.nodes.push(copy);
    added.push({ copy, source });
    result.applied += 1;
    result.notes.push(`Place ${label(copy.name)} on a server: it isn't deployed yet.`);
    for (const variable of copy.variables) {
      if (variable.secret) {
        result.notes.push(`Set ${label(copy.name)}.${variable.key}: secrets aren't promoted.`);
      }
    }
  }
  // Routes are mapped only now so they can point at services created by this same promote.
  for (const { copy, source } of added) {
    if (copy.kind === 'proxy' && source.kind === 'proxy') copy.routes = mapRoutes(source.routes);
  }

  for (const change of chosen.filter((c) => c.kind === 'set-field')) {
    const source = findNodeByName(graph, sourceId, change.nodeName);
    const target = findNodeByName(graph, targetId, change.nodeName);
    if (source === undefined || target === undefined) continue;
    if (applyField(change, source, target, mapRoutes, (note) => result.notes.push(note), label)) {
      result.applied += 1;
    }
  }

  for (const change of chosen.filter((c) => c.kind === 'remove-node')) {
    const target = findNodeByName(graph, targetId, change.nodeName);
    if (target === undefined) continue;
    removeNode(graph, target.id);
    result.applied += 1;
  }
  return result;
}

function applyField(
  change: EnvChange,
  source: InfraNode,
  target: InfraNode,
  mapRoutes: (routes: readonly ProxyRoute[]) => ProxyRoute[],
  note: (text: string) => void,
  label: (name: string) => string,
): boolean {
  const { field } = change;
  if (field === null || source.kind !== target.kind) return false;

  if (field.startsWith('variables.')) {
    const key = field.slice('variables.'.length);
    const from = source.variables.find((v) => v.key === key);
    const index = target.variables.findIndex((v) => v.key === key);
    if (from === undefined) {
      if (index !== -1) target.variables.splice(index, 1);
      return index !== -1;
    }
    if (index === -1) {
      target.variables.push({ ...from, value: from.secret ? '' : from.value });
      if (from.secret) note(`Set ${label(target.name)}.${key}: secrets aren't promoted.`);
    } else {
      const existing = target.variables[index];
      if (existing !== undefined) existing.value = from.value;
    }
    return true;
  }

  switch (field) {
    case 'listen':
      target.listen = structuredClone(source.listen);
      return true;
    case 'source':
      if (source.kind !== 'app' || target.kind !== 'app') return false;
      target.source = structuredClone(source.source);
      return true;
    case 'startCommand':
      if (source.kind !== 'app' || target.kind !== 'app') return false;
      target.startCommand = source.startCommand;
      return true;
    case 'replicas':
      if (source.kind !== 'app' || target.kind !== 'app') return false;
      target.replicas = source.replicas;
      return true;
    case 'healthcheck':
      if (source.kind !== 'app' || target.kind !== 'app') return false;
      target.healthcheck = structuredClone(source.healthcheck);
      return true;
    case 'resources':
      if (source.kind !== 'app' || target.kind !== 'app') return false;
      target.resources = { ...source.resources };
      return true;
    case 'performance':
      if (source.kind === 'app' && target.kind === 'app')
        target.performance = { ...source.performance };
      else if (source.kind === 'database' && target.kind === 'database') {
        target.performance = { ...source.performance };
      } else return false;
      return true;
    case 'autoscaling':
      if (source.kind !== 'app' || target.kind !== 'app') return false;
      target.autoscaling = structuredClone(source.autoscaling);
      return true;
    case 'release':
      if (source.kind !== 'app' || target.kind !== 'app') return false;
      target.release = { ...source.release };
      return true;
    case 'logging':
      if (source.kind !== 'app' || target.kind !== 'app') return false;
      target.logging = structuredClone(source.logging);
      return true;
    case 'backup':
      if (source.kind !== 'database' || target.kind !== 'database') return false;
      target.backup = structuredClone(source.backup);
      return true;
    case 'loadBalancing':
      if (source.kind !== 'proxy' || target.kind !== 'proxy') return false;
      target.loadBalancing = { ...source.loadBalancing };
      return true;
    case 'engine':
      if (source.kind === 'database' && target.kind === 'database') target.engine = source.engine;
      else if (source.kind === 'proxy' && target.kind === 'proxy') target.engine = source.engine;
      else return false;
      return true;
    case 'version':
      if (source.kind !== 'database' || target.kind !== 'database') return false;
      target.version = source.version;
      return true;
    case 'volume':
      if (source.kind !== 'database' || target.kind !== 'database') return false;
      target.volume = structuredClone(source.volume);
      return true;
    case 'routes':
      if (source.kind !== 'proxy' || target.kind !== 'proxy') return false;
      target.routes = mapRoutes(source.routes);
      return true;
    default:
      return false;
  }
}
