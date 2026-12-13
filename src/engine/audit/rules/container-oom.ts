import { hostMemory, OOM_DOCS } from '../../resources/memory';
import { containerState } from '../../resources/state';
import type { AuditFinding, AuditRule } from '../types';

export const containerOom: AuditRule = {
  id: 'container-oom',
  severity: 'error',
  title: 'Container killed by out-of-memory',
  rationale:
    'A process that needs more memory than its limit, or than the server has, is killed with exit code 137 and restarts in a loop.',
  docsUrl: OOM_DOCS,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const node of graph.nodes) {
      const host = graph.hosts.find((candidate) => candidate.id === node.placement?.hostId);
      if (host === undefined) continue;
      const replicas = hostMemory(graph, host).containers.filter((c) => c.node.id === node.id);
      const killed = replicas.filter((c) => c.killedBy !== null);
      if (killed.length === 0) continue;
      const state = containerState(graph, node);
      const all = state.status === 'restarting' && killed.length === replicas.length;
      const byLimit = killed[0]?.killedBy === 'oom-limit';
      findings.push({
        ruleId: 'container-oom',
        severity: 'error',
        message: all
          ? state.title
          : `${node.name}: ${String(killed.length)} of ${String(replicas.length)} replicas killed by out-of-memory (exit code 137)`,
        fix: all
          ? state.fix
          : byLimit
            ? `Raise the memory limit of ${node.name} above what one replica needs.`
            : `Move ${host.name} to a server with more memory, or shrink what runs on it: the kernel kills the biggest process first.`,
        docsUrl: OOM_DOCS,
        at: [{ type: 'service', id: node.id }],
        trace: null,
      });
    }
    return findings;
  },
};
