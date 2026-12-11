import {
  addApp,
  addCaddy,
  addPostgres,
  addPrivateNetwork,
  addServer,
  addZone,
  allowPorts,
  deploy,
  failureCause,
  fromInternet,
  newProject,
  percentText,
  privateIp,
  publicIp,
  publishPort,
  routeTo,
  simulateLoad,
  wire,
} from './builders';
import { findService, hostOf, reaches } from '../../engine/missions/checks';
import type { GoalResult, Mission } from '../../engine/missions/types';
import type { Host, InfraGraph } from '../../engine/model/types';

const ENTRY = 'https://app.example.com/';

const notDone = (detail: string): GoalResult => ({ done: false, detail, trace: null });
const done: GoalResult = { done: true, detail: null, trace: null };

/** Servers that run an app behind the proxy, apart from the proxy's own server and the database's. */
function poolServers(graph: InfraGraph): Host[] {
  const caddy = findService(graph, 'caddy');
  if (caddy?.kind !== 'proxy') return [];
  const keep = new Set(
    [caddy, ...graph.nodes.filter((node) => node.kind === 'database')].flatMap((node) => {
      const host = hostOf(graph, node);
      return host === undefined ? [] : [host.id];
    }),
  );
  const servers = new Map<string, Host>();
  for (const route of caddy.routes) {
    const target = graph.nodes.find((node) => node.id === route.targetId);
    const host = target?.kind === 'app' ? hostOf(graph, target) : undefined;
    if (host !== undefined && !keep.has(host.id)) servers.set(host.id, host);
  }
  return [...servers.values()];
}

function spread(graph: InfraGraph): GoalResult {
  const servers = poolServers(graph);
  if (servers.length >= 2) return done;
  return notDone(
    servers.length === 0
      ? 'No server besides lb-1 and db-1 runs a service behind caddy.'
      : `Only ${servers.map((host) => host.name).join(', ')} runs services behind caddy: one server is a single point of failure.`,
  );
}

function survives(graph: InfraGraph): GoalResult {
  const servers = poolServers(graph);
  if (servers.length === 0)
    return notDone('No server besides lb-1 and db-1 runs a service behind caddy.');
  for (const host of servers) {
    const result = simulateLoad(graph, {
      entry: ENTRY,
      rps: 40,
      durationSec: 120,
      commands: [{ atSec: 30, command: { kind: 'kill-host', hostId: host.id } }],
    });
    const { errorRate } = result.window(60, 120);
    if (errorRate >= 0.01) {
      return notDone(
        `With ${host.name} down, ${percentText(errorRate)} of the requests between 60 s and 120 s still fail (${failureCause(result, 60, 120)}).`,
      );
    }
  }
  return done;
}

export const chaos: Mission = {
  id: 'chaos',
  number: 11,
  title: 'Lose a server, keep the site',
  tagline: 'Pull the plug on a server and watch nothing happen.',
  topics: ['Redundancy', 'Failure domains', 'Health checks', 'Private networks'],
  brief: [
    "The site is split over four servers: lb-1 runs Caddy, app-1 runs api (two replicas), db-1 runs Postgres, and app-2 is a new, empty server on the same private network. Caddy reaches api through app-1's private address. Everything works, until app-1 goes down: two replicas on one server are one failure, not two.",
    'Redundancy needs a second copy somewhere else: a duplicate of api on app-2, listed in the same proxy pool. Even then, a proxy without health checks keeps sending a dead server its half of the requests. Simulate the outage before the real one finds you.',
    'Goal: api runs on two servers besides lb-1 and db-1, and when either of them is switched off at 30 s, fewer than 1% of the requests between 60 s and 120 s fail. https://app.example.com keeps working.',
  ],
  build(random, now) {
    const project = newProject(11, 'Lose a server, keep the site', random, now);
    const app1 = addServer(project, random, 'app-1');
    const app2 = addServer(project, random, 'app-2');
    const lb1 = addServer(project, random, 'lb-1');
    const db1 = addServer(project, random, 'db-1');
    allowPorts(lb1, 'cloudFirewall', [22, 80, 443], random);
    addPrivateNetwork(project, random, [app1, app2, lb1, db1]);
    const caddy = addCaddy(project, random, { x: 60, y: 200 });
    const api = addApp(
      project,
      random,
      'api',
      { x: 380, y: 200 },
      { image: 'ghcr.io/acme/api:1.4' },
    );
    api.replicas = 2;
    const postgres = addPostgres(project, random, { x: 700, y: 200 });
    wire(project, random, api, postgres);
    const url = api.variables.find((variable) => variable.key === 'DATABASE_URL');
    if (url === undefined) throw new Error('Expected a DATABASE_URL variable');
    url.value = `postgresql://\${{postgres.POSTGRES_USER}}:\${{postgres.POSTGRES_PASSWORD}}@${privateIp(db1)}:5432/\${{postgres.POSTGRES_DB}}`;
    routeTo(project, random, caddy, api, 'app.example.com');
    deploy(project, caddy, lb1, [publishPort(80), publishPort(443)]);
    deploy(project, api, app1, [publishPort(3000, 3000, privateIp(app1))]);
    deploy(project, postgres, db1, [publishPort(5432, 5432, privateIp(db1))]);
    addZone(project, random, 'hetzner-dns', [{ name: 'app', value: publicIp(lb1) }]);
    return project;
  },
  goals: [
    {
      id: 'two-servers',
      text: 'api runs on two servers besides lb-1 and db-1',
      keep: false,
      check: spread,
    },
    {
      id: 'survives-outage',
      text: 'Switching off either of them leaves under 1% errors between 60 s and 120 s',
      keep: false,
      check: survives,
    },
    {
      id: 'site-up',
      text: 'https://app.example.com still reaches api',
      keep: true,
      check: (graph) => reaches(graph, fromInternet('https://app.example.com'), { service: 'api' }),
    },
  ],
  hints: [
    'Open the Simulate tab, set RPS to 40 and use Chaos > Kill server for app-1. Everything fails: all of api lives on that one server, and the Requests chart shows 502s.',
    "Select api and use Duplicate service in the inspector: you get api-2 with the same variables, not placed anywhere yet. In its Deploy tab choose app-2 as the Server and publish 3000 on app-2's private address, exactly as api is published on app-1.",
    'Caddy needs to know about the copy: in its Networking tab add a route for app.example.com to api-2 on port 3000. Two routes with the same host and path form a pool, and the trace says which members it balances across.',
    "Kill app-1 again. Half of the requests still fail: with no health checks Caddy keeps sending the dead server its share. In caddy's Networking tab, Load balancing section, set Health checks to Passive (or Active, which needs Healthcheck on in both api services' Settings tab).",
  ],
  lessons: [
    {
      text: 'A server is a failure domain: everything on it fails together. Replicas on the same server protect against a crashed process, not a dead machine, so copies of a service need to sit on different servers.',
      docsUrl: 'https://docs.docker.com/engine/containers/start-containers-automatically/',
    },
    {
      text: 'A proxy balances across several upstreams listed in one group. By default it has no idea one of them died; health checks, passive (react to failed requests) or active (probe a path), are what remove it.',
      docsUrl: 'https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#health-checks',
    },
    {
      text: 'nginx does the same with upstream blocks: max_fails and fail_timeout are its passive checks, while active health checks need nginx Plus.',
      docsUrl: 'https://nginx.org/en/docs/http/ngx_http_upstream_module.html#server',
    },
    {
      text: "Servers in one private network reach each other by private address, and a port published on that address is not reachable from the public internet. That's how the proxy talks to services on other servers.",
      docsUrl: 'https://docs.hetzner.com/networking/networks/overview/',
    },
  ],
};
