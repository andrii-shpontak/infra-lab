import { nodesIn } from '../environments/helpers';
import { fqdnOf } from '../graph/derived';
import type { DependencyEdge } from '../graph/edges';
import { publishAddressProblem } from '../graph/validation';
import type { InfraGraph, InfraNode } from '../model/types';
import { parseReferences } from '../variables/references';
import { resolveNodeVariables } from '../variables/resolve';
import { parseTarget } from './target';
import { privateUpstream } from './upstream';
import type { TargetSuggestion, TraceRequest, TraceSource } from './types';

function publicSuggestions(graph: InfraGraph): TargetSuggestion[] {
  const result: TargetSuggestion[] = [];
  for (const zone of graph.dnsZones) {
    for (const record of zone.records) {
      if ((record.type !== 'A' && record.type !== 'CNAME') || record.name.includes('*')) continue;
      const fqdn = fqdnOf(zone, record);
      result.push({ label: fqdn, target: `https://${fqdn}` });
    }
  }
  for (const host of graph.hosts) {
    if (host.publicIp === null) continue;
    result.push({ label: `SSH to ${host.name}`, target: `ssh root@${host.publicIp}` });
  }
  for (const node of graph.nodes) {
    const host = graph.hosts.find((h) => h.id === node.placement?.hostId);
    if (host?.publicIp == null || node.placement === null) continue;
    for (const publish of node.placement.publish) {
      const exposed = publish.hostAddress === '0.0.0.0' || publish.hostAddress === host.publicIp;
      if (!exposed || publish.protocol !== 'tcp' || publishAddressProblem(host, publish) !== null) {
        continue;
      }
      const scheme = node.kind === 'database' ? 'tcp' : 'http';
      result.push({
        label: `${node.name} via ${host.name}:${String(publish.hostPort)}`,
        target: `${scheme}://${host.publicIp}:${String(publish.hostPort)}`,
      });
    }
  }
  return result;
}

/** Resolved variables of `node` that hold a connection URL, as the credential-free target a client would dial. */
export function variableTargets(
  graph: InfraGraph,
  node: InfraNode,
): { key: string; target: string }[] {
  const result: { key: string; target: string }[] = [];
  for (const variable of resolveNodeVariables(graph, node.id)) {
    if (!variable.value.includes('://')) continue;
    const parsed = parseTarget(variable.value);
    if (typeof parsed !== 'string') result.push({ key: variable.key, target: parsed.display });
  }
  return result;
}

function serviceSuggestions(graph: InfraGraph, source: InfraNode): TargetSuggestion[] {
  const result: TargetSuggestion[] = variableTargets(graph, source).map(({ key, target }) => ({
    label: key,
    target,
  }));
  for (const node of nodesIn(graph, source.environmentId)) {
    if (node.id === source.id || node.placement === null) continue;
    for (const listen of node.listen) {
      const scheme = listen.protocol === 'http' ? 'http' : 'tcp';
      const label = `${node.name}:${String(listen.port)}`;
      result.push({ label, target: `${scheme}://${label}` });
    }
  }
  return result;
}

export function suggestTargets(graph: InfraGraph, source: TraceSource): TargetSuggestion[] {
  let all: TargetSuggestion[];
  if (source.kind === 'service') {
    const node = graph.nodes.find((n) => n.id === source.nodeId);
    all = node === undefined ? [] : serviceSuggestions(graph, node);
  } else {
    all = publicSuggestions(graph);
  }
  const seen = new Set<string>();
  return all.filter((suggestion) => {
    if (seen.has(suggestion.target)) return false;
    seen.add(suggestion.target);
    return true;
  });
}

export function connectionRequest(graph: InfraGraph, edge: DependencyEdge): TraceRequest | null {
  const source = graph.nodes.find((n) => n.id === edge.sourceId);
  const target = graph.nodes.find((n) => n.id === edge.targetId);
  if (source === undefined || target === undefined) return null;
  const from: TraceSource = { kind: 'service', nodeId: source.id };

  if (edge.kind === 'route') {
    if (source.kind !== 'proxy') return null;
    const route = source.routes.find((r) => r.targetId === target.id);
    if (route === undefined) return null;
    const upstream = privateUpstream(graph, source, target, route.targetPort);
    return {
      source: from,
      target:
        upstream === null
          ? `http://${target.name}:${String(route.targetPort)}`
          : `http://${upstream.ip}:${String(upstream.hostPort)}`,
    };
  }

  const resolved = resolveNodeVariables(graph, source.id);
  for (const variable of source.variables) {
    if (!parseReferences(variable.value).some((ref) => ref.nodeName === target.name)) continue;
    const value = resolved.find((r) => r.key === variable.key)?.value ?? '';
    const parsed = value.includes('://') ? parseTarget(value) : null;
    if (parsed !== null && typeof parsed !== 'string') {
      return { source: from, target: parsed.display };
    }
  }
  const port = target.listen[0]?.port;
  return port === undefined
    ? null
    : { source: from, target: `tcp://${target.name}:${String(port)}` };
}
