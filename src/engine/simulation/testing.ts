import { createCounterRandom } from '../counterRandom';
import { createPrivateNetwork } from '../graph/factories';
import { connect } from '../graph/operations';
import { addNetwork, attachHost } from '../graph/topology';
import type { AppNode, DatabaseNode, Host, InfraGraph, ProxyNode } from '../model/types';
import { allowIn, app, database, deploy, first, graphWithHosts, proxy, pub } from '../testing';
import type { Scenario, SimCommand } from './types';

export interface Stack {
  graph: InfraGraph;
  host: Host;
  caddy: ProxyNode;
  api: AppNode;
  postgres: DatabaseNode;
  entry: string;
}

/** Caddy, api and Postgres on one server; any Host header reaches api. */
export function singleServerStack(replicas = 3): Stack {
  const { graph, hosts, random } = graphWithHosts('hetzner');
  const host = first(hosts);
  allowIn(host, 80);
  const api = app('api');
  api.replicas = replicas;
  const postgres = database('postgres');
  const caddy = proxy('caddy', [{ target: api }]);
  deploy(graph, caddy, host, [pub(80)]);
  deploy(graph, api, host);
  deploy(graph, postgres, host);
  const result = connect(graph, api.id, postgres.id, random);
  if (!result.ok) throw new Error(result.reason);
  return { graph, host, caddy, api, postgres, entry: `http://${host.publicIp ?? ''}/` };
}

export interface PoolStack {
  graph: InfraGraph;
  lb: Host;
  app1: Host;
  app2: Host;
  caddy: ProxyNode;
  api: AppNode;
  api2: AppNode;
  postgres: DatabaseNode;
  entry: string;
}

/** Caddy on lb-1 balancing api on app-1 and api-2 on app-2 over a private network; Postgres on db-1. */
export function poolStack(): PoolStack {
  const { graph, hosts, random } = graphWithHosts('hetzner', 'hetzner', 'hetzner', 'hetzner');
  const [lb, app1, app2, db] = hosts;
  if (lb === undefined || app1 === undefined || app2 === undefined || db === undefined) {
    throw new Error('four hosts expected');
  }
  for (const [index, name] of ['lb-1', 'app-1', 'app-2', 'db-1'].entries()) {
    const host = hosts[index];
    if (host !== undefined) host.name = name;
  }
  const network = createPrivateNetwork('vpc', 'hetzner', graph, random);
  addNetwork(graph, network);
  for (const host of hosts) attachHost(graph, host.id, network.id);
  allowIn(lb, 80);
  const ip = (host: Host): string => first(host.interfaces).ip;
  const api = app('api');
  api.replicas = 2;
  const api2 = app('api-2');
  api2.replicas = 2;
  const postgres = database('postgres');
  const caddy = proxy('caddy', [{ target: api }, { target: api2 }]);
  deploy(graph, caddy, lb, [pub(80)]);
  deploy(graph, api, app1, [pub(3000, 3000, ip(app1))]);
  deploy(graph, api2, app2, [pub(3000, 3000, ip(app2))]);
  deploy(graph, postgres, db, [pub(5432, 5432, ip(db))]);
  for (const node of [api, api2]) {
    const result = connect(graph, node.id, postgres.id, createCounterRandom());
    if (!result.ok) throw new Error(result.reason);
    const url = node.variables.find((variable) => variable.key === 'DATABASE_URL');
    if (url === undefined) throw new Error('DATABASE_URL expected');
    url.value = `postgresql://\${{postgres.POSTGRES_USER}}:\${{postgres.POSTGRES_PASSWORD}}@${ip(db)}:5432/app`;
  }
  return {
    graph,
    lb,
    app1,
    app2,
    caddy,
    api,
    api2,
    postgres,
    entry: `http://${lb.publicIp ?? ''}/`,
  };
}

export function scenario(
  entry: string,
  options: {
    rps?: number;
    durationSec?: number;
    seed?: number;
    pattern?: 'steady' | 'ramp' | 'spike';
    commands?: { atSec: number; command: SimCommand }[];
  } = {},
): Scenario {
  return {
    config: {
      environmentId: 'env-production',
      entry,
      rps: options.rps ?? 60,
      pattern: options.pattern ?? 'steady',
      seed: options.seed ?? 1,
    },
    durationSec: options.durationSec ?? 60,
    commands: options.commands ?? [],
  };
}
