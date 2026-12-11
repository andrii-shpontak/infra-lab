import { subnetPlacements } from '../../graph/derived';
import { AWS_DOCS } from '../../net/docs';
import { trace } from '../../reachability/trace';
import type { TraceRequest } from '../../reachability/types';
import type { AuditFinding, AuditRule } from '../types';

export const privateSubnetNoEgress: AuditRule = {
  id: 'private-subnet-no-egress',
  severity: 'warning',
  title: 'Instance without a way out to the internet',
  rationale:
    'A private subnet has no route to the internet unless it points at a NAT gateway. Without one the instance cannot pull Docker images, install packages or call external APIs, and every attempt just hangs until it times out.',
  docsUrl: AWS_DOCS.natGateway,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const node of graph.nodes) {
      const host = graph.hosts.find((candidate) => candidate.id === node.placement?.hostId);
      if (host === undefined || host.kind !== 'server') continue;
      const [placement] = subnetPlacements(graph, host);
      if (placement === undefined) continue;
      const request: TraceRequest = {
        source: { kind: 'service', nodeId: node.id },
        target: 'https://registry-1.docker.io',
      };
      const result = trace(graph, request);
      if (result.outcome.kind !== 'blocked' || result.hops.at(-1)?.layer !== 'routing') continue;
      findings.push({
        ruleId: 'private-subnet-no-egress',
        severity: 'warning',
        message: `${node.name} runs on ${host.name} in ${placement.subnet.name}, which has no route to the internet: it cannot pull images or call external APIs.`,
        fix: `Create a NAT gateway in a public subnet and route ${placement.subnet.name} to it (or give ${host.name} a public IP in a public subnet).`,
        docsUrl: AWS_DOCS.natGateway,
        at: [
          { type: 'service', id: node.id },
          { type: 'host', id: host.id },
        ],
        trace: request,
      });
    }
    return findings;
  },
};
