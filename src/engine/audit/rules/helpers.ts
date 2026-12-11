import { CLOUDFLARE_DOCS } from '../../net/docs';
import type { AuditContext } from '../types';
import type { InfraGraph, InfraNode, ProxyNode } from '../../model/types';
import { parseTarget } from '../../reachability/target';
import type { MatrixCell } from '../../reachability/types';

export const PUBLISH_DOCS = 'https://docs.docker.com/engine/network/port-publishing/';
export const DOCKER_UFW_DOCS =
  'https://docs.docker.com/engine/network/packet-filtering-firewalls/#docker-and-ufw';
export const VARIABLE_DOCS = 'https://docs.railway.com/guides/variables';

export interface InternetCell {
  node: InfraNode;
  port: number;
  cell: MatrixCell;
}

/** Non-empty cells of the `internet` row: ways the outside world gets in. */
export function internetCells(context: AuditContext): InternetCell[] {
  const row = context.matrix.cells[0] ?? [];
  return context.matrix.columns.flatMap((column, index) => {
    const cell = row[index];
    const node = context.graph.nodes.find((n) => n.id === column.nodeId);
    return cell?.access != null && node !== undefined ? [{ node, port: column.port, cell }] : [];
  });
}

/** `203.0.113.3:5432` out of a matrix request. */
export function endpointOf(target: string | undefined): string {
  const parsed = target === undefined ? null : parseTarget(target);
  return parsed === null || typeof parsed === 'string'
    ? (target ?? '')
    : `${parsed.host}:${String(parsed.port)}`;
}

export const PROXY_HEALTH_DOCS = {
  caddy: 'https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#health-checks',
  nginx: 'https://nginx.org/en/docs/http/ngx_http_upstream_module.html#server',
  traefik: 'https://doc.traefik.io/traefik/routing/services/#health-check',
  cloudflared: CLOUDFLARE_DOCS.tunnel,
  ingress:
    'https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/',
} as const;

/** Services a proxy routes to, one list per host and path prefix; two or more is a load-balanced pool. */
export function routePools(graph: InfraGraph, proxy: ProxyNode): InfraNode[][] {
  const pools = new Map<string, InfraNode[]>();
  for (const route of proxy.routes) {
    const target = graph.nodes.find((node) => node.id === route.targetId);
    if (target === undefined) continue;
    const key = `${route.host}|${route.pathPrefix}`;
    const pool = pools.get(key) ?? [];
    if (!pool.some((member) => member.id === target.id)) pool.push(target);
    pools.set(key, pool);
  }
  return [...pools.values()];
}
