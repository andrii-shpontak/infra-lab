import { publishAddressProblem } from '../../graph/validation';
import type { AuditFinding, AuditRule } from '../types';
import { PUBLISH_DOCS } from './helpers';

export const deadPublish: AuditRule = {
  id: 'dead-publish',
  severity: 'error',
  title: 'Published port that leads nowhere',
  rationale:
    "Docker forwards a published port to a container port. If the container doesn't listen there, or only on 127.0.0.1, every connection fails.",
  docsUrl: PUBLISH_DOCS,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const node of graph.nodes) {
      const host = graph.hosts.find((h) => h.id === node.placement?.hostId);
      if (node.placement === null || host === undefined) continue;
      for (const publish of node.placement.publish) {
        const label = `${publish.hostAddress}:${String(publish.hostPort)} → ${String(publish.containerPort)}`;
        const listeners = node.listen.filter((l) => l.port === publish.containerPort);
        const addressProblem = publishAddressProblem(host, publish);
        let problem: string | null =
          addressProblem === null ? null : `Docker can't start the container: ${addressProblem}`;
        let fix = `Use an address ${host.name} owns (0.0.0.0, 127.0.0.1 or a private network IP) in ${node.name}'s Deploy tab.`;
        if (problem === null && publish.protocol === 'tcp' && listeners.length === 0) {
          const ports = [...new Set(node.listen.map((l) => String(l.port)))];
          problem = `it listens on ${ports.length === 0 ? 'no port at all' : ports.join(', ')}.`;
          fix = `Change the container port of the publication to a port ${node.name} listens on, or make it listen on ${String(publish.containerPort)}.`;
        } else if (
          problem === null &&
          publish.protocol === 'tcp' &&
          listeners.every((l) => l.address === '127.0.0.1')
        ) {
          problem = `it listens on 127.0.0.1:${String(publish.containerPort)} only, which Docker's forwarded traffic never reaches.`;
          fix = 'Listen on 0.0.0.0 (e.g. HOST=0.0.0.0, --host 0.0.0.0).';
        }
        if (problem === null) continue;
        findings.push({
          ruleId: 'dead-publish',
          severity: 'error',
          message: `${node.name} publishes ${label}, but ${problem}`,
          fix,
          docsUrl: PUBLISH_DOCS,
          at: [{ type: 'service', id: node.id }],
          trace: null,
        });
      }
    }
    return findings;
  },
};
