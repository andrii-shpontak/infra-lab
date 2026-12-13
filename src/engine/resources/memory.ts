import { isCluster } from '../graph/kubernetes';
import { publishAddressProblem } from '../graph/validation';
import {
  backupServiceName,
  hasBackupSidecar,
  hasOffsiteUploader,
  offsiteServiceName,
} from '../generators/compose';
import type {
  DatabaseEngine,
  DatabaseNode,
  Host,
  InfraGraph,
  InfraNode,
  ProxyEngine,
} from '../model/types';

/** What Ubuntu with dockerd and sshd holds before any container starts. */
export const OS_RESERVED_MB = 300;

/** Resident memory of an idle database per engine; databases have no cgroup limit in the model. */
export const DATABASE_MEMORY_MB: Record<DatabaseEngine, number> = {
  postgres: 200,
  mysql: 400,
  redis: 50,
  mongo: 300,
};

export const PROXY_MEMORY_MB: Record<ProxyEngine, number> = {
  caddy: 40,
  nginx: 20,
  traefik: 60,
  cloudflared: 30,
  ingress: 0,
};

/** The backup sidecar idles between dumps; rclone sleeps between uploads. */
export const BACKUP_SIDECAR_MB = 20;
export const OFFSITE_UPLOADER_MB = 30;

export const OOM_DOCS = 'https://docs.docker.com/engine/containers/resource_constraints/';
export const K8S_MEMORY_DOCS =
  'https://kubernetes.io/docs/tasks/configure-pod-container/assign-memory-resource/';

/** `oom-limit`: the cgroup limit of the container; `oom-host`: the kernel ran out of memory for the whole server. */
export type OomReason = 'oom-limit' | 'oom-host';

export interface MemoryContainer {
  node: InfraNode;
  /** `<environment>-<service>-<replica>`, the name `docker ps` shows. */
  name: string;
  replica: number;
  /** What it holds while it runs; an app that outgrows its limit is killed at the limit. */
  usageMb: number;
  /** `null` for databases and proxies: only apps get a cgroup limit. */
  limitMb: number | null;
  killedBy: OomReason | null;
}

export interface SidecarContainer extends MemoryContainer {
  node: DatabaseNode;
  service: string;
}

export interface HostMemory {
  totalMb: number;
  reservedMb: number;
  containers: MemoryContainer[];
  sidecars: SidecarContainer[];
  /** The system plus every container that is still alive. */
  usedMb: number;
}

export const containerName = (graph: InfraGraph, node: InfraNode, replica: number): string => {
  const environment = graph.environments.find((candidate) => candidate.id === node.environmentId);
  return `${environment?.name ?? node.environmentId}-${node.name}-${String(replica)}`;
};

export const replicasOf = (node: InfraNode): number =>
  node.kind === 'app' ? Math.max(1, node.replicas) : 1;

/** Containers that actually started on `host`: a service whose port publication Docker refuses never runs. */
export function startedNodes(graph: InfraGraph, host: Host): InfraNode[] {
  return graph.nodes.filter(
    (node) =>
      node.placement?.hostId === host.id &&
      !node.placement.publish.some((publish) => publishAddressProblem(host, publish) !== null) &&
      !(node.kind === 'proxy' && node.engine === 'ingress'),
  );
}

export function usageMb(node: InfraNode): number {
  switch (node.kind) {
    case 'app':
      return node.performance.peakMemoryMb;
    case 'database':
      return DATABASE_MEMORY_MB[node.engine];
    case 'proxy':
      return PROXY_MEMORY_MB[node.engine];
  }
}

function sidecarsOf(graph: InfraGraph, node: InfraNode): SidecarContainer[] {
  if (node.kind !== 'database' || !hasBackupSidecar(node)) return [];
  const make = (service: string, usageMb: number): SidecarContainer => ({
    node,
    service,
    name: containerName(graph, { ...node, name: service }, 1),
    replica: 1,
    usageMb,
    limitMb: null,
    killedBy: null,
  });
  return [
    make(backupServiceName(node), BACKUP_SIDECAR_MB),
    ...(hasOffsiteUploader(node) ? [make(offsiteServiceName(node), OFFSITE_UPLOADER_MB)] : []),
  ];
}

/**
 * Cloud VMs have no swap by default, so there is no slow-but-alive middle ground: the moment
 * the sum passes the server's RAM the kernel kills the biggest process.
 */
export function hostMemory(graph: InfraGraph, host: Host): HostMemory {
  const onCluster = isCluster(host);
  const containers: MemoryContainer[] = [];
  const sidecars: SidecarContainer[] = [];
  if (host.kind === 'server' || onCluster) {
    for (const node of startedNodes(graph, host)) {
      if (!onCluster) sidecars.push(...sidecarsOf(graph, node));
      for (let replica = 1; replica <= replicasOf(node); replica += 1) {
        const limitMb = node.kind === 'app' ? node.resources.memoryMb : null;
        const wanted = usageMb(node);
        const overLimit = limitMb !== null && wanted > limitMb;
        containers.push({
          node,
          name: containerName(graph, node, replica),
          replica,
          usageMb: overLimit ? limitMb : wanted,
          limitMb,
          killedBy: overLimit ? 'oom-limit' : null,
        });
      }
    }
  }
  const reservedMb = OS_RESERVED_MB;
  const sidecarMb = sidecars.reduce((sum, c) => sum + c.usageMb, 0);
  if (host.kind === 'server') {
    const alive = (): MemoryContainer[] => containers.filter((c) => c.killedBy === null);
    const used = (): number => alive().reduce((sum, c) => sum + c.usageMb, reservedMb + sidecarMb);
    while (used() > host.size.memoryMb) {
      const victim = alive().sort(
        (a, b) => b.usageMb - a.usageMb || a.name.localeCompare(b.name),
      )[0];
      if (victim === undefined) break;
      victim.killedBy = 'oom-host';
    }
  }
  const usedMb = containers
    .filter((c) => c.killedBy === null)
    .reduce((sum, c) => sum + c.usageMb, onCluster ? 0 : reservedMb + sidecarMb);
  return { totalMb: host.size.memoryMb, reservedMb, containers, sidecars, usedMb };
}
