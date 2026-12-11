import { NODE_PORT_MAX, NODE_PORT_MIN, isCluster } from '../graph/kubernetes';
import type { Host, LabProject } from './types';

const at = (...parts: (string | number)[]): string => parts.map(String).join('.');

function findClusterViolation(host: Host, path: string): string | null {
  if ((host.kind === 'kubernetes-cluster') !== (host.kubernetes !== null)) {
    return `${at(path, 'kubernetes')}: a Kubernetes cluster, and only a cluster, has cluster settings`;
  }
  if (!isCluster(host)) return null;
  if (host.dockerNetworks.length > 0 || host.endpoint !== null || host.listeners.length > 0) {
    return `${path}: a Kubernetes cluster has no Docker networks, no endpoint and no load balancer listeners`;
  }
  const { nodePools } = host.kubernetes;
  if (nodePools.length === 0)
    return `${at(path, 'kubernetes.nodePools')}: a cluster needs a node pool`;
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const [index, pool] of nodePools.entries()) {
    const poolPath = at(path, 'kubernetes.nodePools', index);
    if (pool.count < 1) return `${at(poolPath, 'count')}: a node pool has at least one node`;
    if (ids.has(pool.id)) return `${at(poolPath, 'id')}: duplicate node pool id "${pool.id}"`;
    if (names.has(pool.name))
      return `${at(poolPath, 'name')}: duplicate node pool name "${pool.name}"`;
    ids.add(pool.id);
    names.add(pool.name);
  }
  return null;
}

/** Rules of the Kubernetes part of the model that the field schemas cannot express. */
export function findKubernetesViolation(project: LabProject): string | null {
  const { hosts, nodes, environments, networkPolicies } = project.graph;

  for (const [index, host] of hosts.entries()) {
    const problem = findClusterViolation(host, at('graph.hosts', index));
    if (problem !== null) return problem;
  }

  const nodePorts = new Set<string>();
  for (const [index, node] of nodes.entries()) {
    const placement = node.placement;
    const path = at('graph.nodes', index, 'placement');
    const host = hosts.find((candidate) => candidate.id === placement?.hostId);
    if (
      node.kind === 'proxy' &&
      node.engine === 'ingress' &&
      placement !== null &&
      !isCluster(host)
    ) {
      return `${path}: an Ingress is a Kubernetes resource, so it can only be placed on a cluster`;
    }
    if (placement === null) continue;
    if (!isCluster(host)) {
      if (placement.kubernetes !== null) {
        return `${at(path, 'kubernetes')}: Kubernetes settings exist only on a service placed on a cluster`;
      }
      continue;
    }
    if (placement.kubernetes === null) {
      return `${at(path, 'kubernetes')}: a service on cluster "${host.name}" needs its Service settings`;
    }
    if (placement.publish.length > 0 || placement.dockerNetworkIds.length > 0) {
      return `${path}: a cluster has no published ports and no Docker networks; the Service type replaces them`;
    }
    const { serviceType, nodePort } = placement.kubernetes;
    if (nodePort !== null) {
      if (serviceType !== 'NodePort') {
        return `${at(path, 'kubernetes.nodePort')}: only a NodePort service has a node port`;
      }
      if (nodePort < NODE_PORT_MIN || nodePort > NODE_PORT_MAX) {
        return `${at(path, 'kubernetes.nodePort')}: ${String(nodePort)} is outside the node port range ${String(NODE_PORT_MIN)}-${String(NODE_PORT_MAX)}`;
      }
      const key = `${host.id}|${String(nodePort)}`;
      if (nodePorts.has(key)) {
        return `${at(path, 'kubernetes.nodePort')}: node port ${String(nodePort)} is already used on cluster "${host.name}"`;
      }
      nodePorts.add(key);
    }
  }

  const environmentIds = new Set(environments.map((environment) => environment.id));
  const policyIds = new Set<string>();
  for (const [index, policy] of networkPolicies.entries()) {
    const path = at('graph.networkPolicies', index);
    if (!environmentIds.has(policy.environmentId)) {
      return `${at(path, 'environmentId')}: no environment with id "${policy.environmentId}"`;
    }
    if (policyIds.has(policy.id)) return `${at(path, 'id')}: duplicate policy id "${policy.id}"`;
    policyIds.add(policy.id);
    const ruleIds = new Set<string>();
    for (const [ruleIndex, rule] of policy.ingress.entries()) {
      if (ruleIds.has(rule.id)) {
        return `${at(path, 'ingress', ruleIndex, 'id')}: duplicate rule id "${rule.id}"`;
      }
      ruleIds.add(rule.id);
    }
  }
  return null;
}
