import type { AuditRule } from '../types';
import { endpointOf, internetCells, PUBLISH_DOCS } from './helpers';

export const databaseExposed: AuditRule = {
  id: 'database-exposed',
  severity: 'error',
  title: 'Database reachable from the internet',
  rationale:
    'Databases are scanned and brute-forced within minutes of being exposed. Only the services that need one should reach it.',
  docsUrl: PUBLISH_DOCS,
  check(context) {
    return internetCells(context).flatMap(({ node, cell }) => {
      if (node.kind !== 'database' || cell.access !== 'public') return [];
      const host = context.graph.hosts.find((h) => h.id === node.placement?.hostId);
      return [
        {
          ruleId: 'database-exposed',
          severity: 'error' as const,
          message: `${node.name} on ${host?.name ?? 'its server'} is reachable from the whole internet at ${endpointOf(cell.request?.target)}.`,
          fix: `Remove the publication in ${node.name}'s Deploy tab, or publish it on 127.0.0.1 or a private network address so only your own services connect.`,
          docsUrl: PUBLISH_DOCS,
          at: [
            { type: 'service' as const, id: node.id },
            ...(host === undefined ? [] : [{ type: 'host' as const, id: host.id }]),
          ],
          trace: cell.request,
        },
      ];
    });
  },
};
