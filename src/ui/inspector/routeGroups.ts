import type { ProxyNode } from '../../engine';

type Route = ProxyNode['routes'][number];

/** Routes with the same host and path prefix are one upstream pool; groups keep the order of their first route. */
export function groupRoutes(routes: readonly Route[]): Route[][] {
  const groups = new Map<string, Route[]>();
  for (const route of routes) {
    const key = JSON.stringify([route.host, route.pathPrefix]);
    const group = groups.get(key);
    if (group) group.push(route);
    else groups.set(key, [route]);
  }
  return [...groups.values()];
}
