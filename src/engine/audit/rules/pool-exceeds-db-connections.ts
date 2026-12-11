import { deriveEdges } from '../../graph/edges';
import type { AppNode } from '../../model/types';
import type { AuditFinding, AuditRule } from '../types';

const POOL_DOCS = 'https://www.postgresql.org/docs/current/runtime-config-connection.html';

/** The most instances the service can run: autoscaling may grow past `replicas`. */
const peakInstances = (app: AppNode): number =>
  app.autoscaling === null ? app.replicas : Math.max(app.replicas, app.autoscaling.max);

export const poolExceedsDbConnections: AuditRule = {
  id: 'pool-exceeds-db-connections',
  severity: 'error',
  title: 'Connection pools exceed the database limit',
  rationale:
    'Every instance of an app keeps its own connection pool. Scaling the app multiplies the connections, and once they pass max_connections the database refuses new ones.',
  docsUrl: POOL_DOCS,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    const edges = deriveEdges(graph).filter((edge) => edge.kind === 'reference');
    for (const database of graph.nodes) {
      if (database.kind !== 'database') continue;
      const clients = [
        ...new Set(
          edges.filter((edge) => edge.targetId === database.id).map((edge) => edge.sourceId),
        ),
      ].flatMap((id) => {
        const node = graph.nodes.find((candidate) => candidate.id === id);
        return node?.kind === 'app' ? [node] : [];
      });
      const parts = clients.map((client) => ({
        client,
        instances: peakInstances(client),
        total: peakInstances(client) * client.performance.dbPoolSize,
      }));
      const total = parts.reduce((sum, part) => sum + part.total, 0);
      if (total <= database.performance.maxConnections) continue;
      const breakdown = parts
        .map(
          (part) =>
            `${part.client.name}: ${String(part.instances)} × pool ${String(part.client.performance.dbPoolSize)}`,
        )
        .join(', ');
      findings.push({
        ruleId: 'pool-exceeds-db-connections',
        severity: 'error',
        message: `${database.name} allows ${String(database.performance.maxConnections)} connections, but its clients can open ${String(total)} (${breakdown}): the database will answer "too many connections".`,
        fix: `Lower the DB pool of the clients, cap their replicas or autoscaling max, put a pooler such as PgBouncer in front, or raise max connections on ${database.name}.`,
        docsUrl: POOL_DOCS,
        at: [
          { type: 'service', id: database.id },
          ...parts.map((part) => ({ type: 'service' as const, id: part.client.id })),
        ],
        trace: null,
      });
    }
    return findings;
  },
};
