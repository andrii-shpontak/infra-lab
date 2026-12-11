import { TIER_RANK } from '../../environments/helpers';
import type { TraceLocation } from '../../reachability/types';
import type { AuditFinding, AuditRule } from '../types';

const DOCKER_NETWORKS_DOCS = 'https://docs.docker.com/engine/network/';

export const environmentsShareNetwork: AuditRule = {
  id: 'environments-share-network',
  severity: 'warning',
  title: 'Environments share a Docker network',
  rationale:
    "Docker's embedded DNS knows nothing about environments: when services of two environments sit on one Docker network, a name like postgres resolves to every container with that name, and a client can end up talking to the other environment's database.",
  docsUrl: DOCKER_NETWORKS_DOCS,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const host of graph.hosts) {
      for (const network of host.dockerNetworks) {
        const members = graph.nodes.filter(
          (node) =>
            node.placement?.hostId === host.id &&
            node.placement.dockerNetworkIds.includes(network.id),
        );
        const environments = graph.environments.filter((environment) =>
          members.some((node) => node.environmentId === environment.id),
        );
        if (environments.length < 2) continue;
        const names = environments.map((environment) => environment.name);
        const joined = `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;
        // The least important environment is the one to move, so the finding belongs to it.
        const byRank = [...environments].sort((a, b) => TIER_RANK[a.tier] - TIER_RANK[b.tier]);
        const mover = byRank[0]?.name ?? '';
        const services = byRank.flatMap((environment): TraceLocation[] => {
          const first = members.find((node) => node.environmentId === environment.id);
          return first === undefined ? [] : [{ type: 'service', id: first.id }];
        });
        findings.push({
          ruleId: 'environments-share-network',
          severity: 'warning',
          message: `${joined} share Docker network ${network.name} on ${host.name}.`,
          fix: `Create a separate Docker network for ${mover} on ${host.name} and move its services there.`,
          docsUrl: DOCKER_NETWORKS_DOCS,
          at: [{ type: 'host', id: host.id }, ...services],
          trace: null,
        });
      }
    }
    return findings;
  },
};
