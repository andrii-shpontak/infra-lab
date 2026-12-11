import { nodeLabel } from '../../environments/helpers';
import { publishConflicts } from '../../graph/validation';
import type { AuditFinding, AuditRule } from '../types';
import { PUBLISH_DOCS } from './helpers';

export const portConflict: AuditRule = {
  id: 'port-conflict',
  severity: 'error',
  title: 'Two containers publish the same port',
  rationale:
    'A server port can be published by one container only. Docker refuses to start the second one, so it is simply not running, whichever environment it belongs to.',
  docsUrl: PUBLISH_DOCS,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const conflict of publishConflicts(graph)) {
      const [earlierId, laterId] = conflict.nodeIds;
      const earlier = graph.nodes.find((node) => node.id === earlierId);
      const later = graph.nodes.find((node) => node.id === laterId);
      const host = graph.hosts.find((h) => h.id === conflict.hostId);
      if (earlier === undefined || later === undefined || host === undefined) continue;
      const loser = nodeLabel(graph, later);
      findings.push({
        ruleId: 'port-conflict',
        severity: 'error',
        message: `${loser} can't start on ${host.name}: ${conflict.message} (taken by ${nodeLabel(graph, earlier)}).`,
        fix: `Publish ${loser} on another port, or move it to another server in its Deploy tab.`,
        docsUrl: PUBLISH_DOCS,
        at: [
          { type: 'service', id: later.id },
          { type: 'service', id: earlier.id },
        ],
        trace: null,
      });
    }
    return findings;
  },
};
