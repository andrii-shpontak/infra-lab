import { isCluster } from '../graph/kubernetes';
import type { DatabaseEngine, Host, InfraGraph, InfraNode } from '../model/types';
import { DISK_DOCS, hostDisk } from './disk';
import { hostMemory, K8S_MEMORY_DOCS, OOM_DOCS, type OomReason } from './memory';

export type RestartReason = OomReason | 'disk-full';

export type ContainerState =
  | { status: 'running' }
  | {
      status: 'restarting';
      exitCode: number;
      reason: RestartReason;
      title: string;
      detail: string;
      fix: string;
      docsUrl: string;
      /** What the process wrote before it died, without the engine's timestamp prefix; empty when the kernel killed it without a word. */
      logLines: string[];
    };

type Restarting = Extract<ContainerState, { status: 'restarting' }>;

const RUNNING: ContainerState = { status: 'running' };

/** What each engine prints when a write fails with ENOSPC, up to the line where it gives up. */
const ENOSPC_LOG: Record<DatabaseEngine, string[]> = {
  postgres: ['PANIC:  could not write to file "pg_wal/xlogtemp.29": No space left on device'],
  mysql: [
    "Disk is full writing './binlog.000003' (OS errno 28 - No space left on device). Waiting for someone to free space...",
    "Binary logging not possible. Message: An error occurred during flush stage of the commit. 'binlog_error_action' is set to 'ABORT_SERVER'. Hence aborting the server.",
  ],
  redis: [
    'Error writing to the AOF file: No space left on device',
    "Can't recover from AOF write error when the AOF fsync policy is 'always'. Exiting...",
  ],
  mongo: [
    'WiredTiger error: pwrite: failed to write 4096 bytes at offset 0: No space left on device',
    'Fatal assertion 4671205 at src/mongo/db/storage/wiredtiger/wiredtiger_util.cpp',
    '***aborting after fassert() failure',
  ],
};

const hostOf = (graph: InfraGraph, node: InfraNode): Host | undefined =>
  graph.hosts.find((candidate) => candidate.id === node.placement?.hostId);

function oomLimit(node: InfraNode, onCluster: boolean): Restarting {
  const limit = node.kind === 'app' ? node.resources.memoryMb : 0;
  const peak = node.kind === 'app' ? node.performance.peakMemoryMb : 0;
  return {
    status: 'restarting',
    exitCode: 137,
    reason: 'oom-limit',
    title: `${node.name} keeps restarting: OOMKilled (exit code 137)`,
    detail: `${node.name} needs about ${String(peak)} MB at its peak but its memory limit is ${String(limit)} MB. The kernel kills the process the moment it crosses the limit (exit code 137 = 128 + SIGKILL, OOMKilled: true) and ${onCluster ? 'the kubelet' : "Docker's restart policy"} starts it again, so it loops.`,
    fix: onCluster
      ? `Raise the memory limit of ${node.name} above ${String(peak)} MB, or reduce what it needs. kubectl describe pod shows Last State: Terminated, Reason: OOMKilled.`
      : `Raise the memory limit of ${node.name} above ${String(peak)} MB (the server must have room for it), or reduce what it needs. docker inspect ${node.name} --format '{{.State.OOMKilled}}' prints true.`,
    docsUrl: onCluster ? K8S_MEMORY_DOCS : OOM_DOCS,
    logLines: [],
  };
}

function oomHost(node: InfraNode, host: Host, neededMb: number): Restarting {
  return {
    status: 'restarting',
    exitCode: 137,
    reason: 'oom-host',
    title: `${node.name} keeps restarting: OOMKilled (exit code 137)`,
    detail: `The containers on ${host.name} need ${String(neededMb)} MB together with the operating system, but the server has ${String(host.size.memoryMb)} MB and cloud VMs have no swap, so the kernel killed ${node.name}, the biggest process. Docker reports the same OOMKilled: true as for a container limit; dmesg tells them apart ("Out of memory: Killed process").`,
    fix: `Move to a server with more memory, or shrink what runs on ${host.name}.`,
    docsUrl: OOM_DOCS,
    logLines: [],
  };
}

function diskFull(node: InfraNode, host: Host, graph: InfraGraph): Restarting {
  const disk = hostDisk(graph, host);
  const biggest = [...disk.breakdown].sort((a, b) => b.gb - a.gb)[0];
  const engine = node.kind === 'database' ? node.engine : 'postgres';
  const logs = biggest?.category === 'logs';
  return {
    status: 'restarting',
    exitCode: 1,
    reason: 'disk-full',
    title: `${node.name} keeps restarting: No space left on device`,
    detail: `The disk of ${host.name} is full (${disk.usedGb.toFixed(1)} of ${String(disk.sizeGb)} GB wanted)${biggest === undefined ? '' : `; the biggest item is ${biggest.label} with ${biggest.gb.toFixed(1)} GB`}. ${node.name} cannot write to its data directory (ENOSPC), crashes, and Docker restarts it into the same error.`,
    fix: logs
      ? 'Limit the json-file log of the app (Log rotation in its Deploy tab, or max-size and max-file in compose); a bigger disk only postpones the problem.'
      : `Free space on ${host.name} or give it a larger disk.`,
    docsUrl: DISK_DOCS,
    logLines: ENOSPC_LOG[engine],
  };
}

function compute(graph: InfraGraph, node: InfraNode): { state: ContainerState; down: number } {
  const host = hostOf(graph, node);
  if (host === undefined) return { state: RUNNING, down: 0 };
  if (isCluster(host)) {
    if (node.kind !== 'app' || node.performance.peakMemoryMb <= node.resources.memoryMb) {
      return { state: RUNNING, down: 0 };
    }
    return { state: oomLimit(node, true), down: Math.max(1, node.replicas) };
  }
  if (host.kind !== 'server') return { state: RUNNING, down: 0 };

  const memory = hostMemory(graph, host);
  const mine = memory.containers.filter((container) => container.node.id === node.id);
  const killed = mine.filter((container) => container.killedBy !== null);
  if (mine.length > 0 && killed.length === mine.length) {
    const reason = killed[0]?.killedBy;
    const neededMb =
      memory.reservedMb +
      memory.containers
        .filter((c) => c.killedBy !== 'oom-limit')
        .reduce((sum, c) => sum + c.usageMb, 0);
    return {
      state: reason === 'oom-limit' ? oomLimit(node, false) : oomHost(node, host, neededMb),
      down: killed.length,
    };
  }
  if (node.kind === 'database' && mine.length > 0 && hostDisk(graph, host).full) {
    return { state: diskFull(node, host, graph), down: mine.length };
  }
  return { state: RUNNING, down: killed.length };
}

/**
 * A service is restarting only when every replica of it is dead; a pool that lost one
 * instance still serves, and `downReplicas` says how many instances to start crashed.
 */
export function containerState(graph: InfraGraph, node: InfraNode): ContainerState {
  return compute(graph, node).state;
}

export function downReplicas(graph: InfraGraph, node: InfraNode): number {
  return compute(graph, node).down;
}
