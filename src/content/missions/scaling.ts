import {
  addApp,
  addCaddy,
  addPostgres,
  addServer,
  addZone,
  allowPorts,
  deploy,
  failureCause,
  fromInternet,
  newProject,
  percentText,
  publicIp,
  publishPort,
  routeTo,
  simulateLoad,
  wire,
} from './builders';
import { dependencyWorks, findService, reaches } from '../../engine/missions/checks';
import type { GoalResult, Mission } from '../../engine/missions/types';
import type { InfraGraph } from '../../engine/model/types';

const ENTRY = 'https://app.example.com/';
const RPS = 150;

const notDone = (detail: string): GoalResult => ({ done: false, detail, trace: null });

const CONNECTION_CAUSE = {
  '500': 'too many connections: replicas × pool exceed max_connections',
};

function loadGoal(graph: InfraGraph): GoalResult {
  const result = simulateLoad(graph, { entry: ENTRY, rps: RPS, durationSec: 60 });
  const window = result.window(30, 60);
  if (window.errorRate < 0.01 && window.p95 < 250) return { done: true, detail: null, trace: null };
  return notDone(
    `At ${String(RPS)} rps, between 30 s and 60 s, ${percentText(window.errorRate)} of requests fail (${failureCause(result, 30, 60, CONNECTION_CAUSE)}) and p95 is ${String(Math.round(window.p95))} ms.`,
  );
}

function crashGoal(graph: InfraGraph): GoalResult {
  const api = findService(graph, 'api');
  if (api === undefined) return notDone("api doesn't exist.");
  const result = simulateLoad(graph, {
    entry: ENTRY,
    rps: RPS,
    durationSec: 60,
    commands: [{ atSec: 30, command: { kind: 'kill-instance', nodeId: api.id } }],
  });
  const { errorRate } = result.window(30, 60);
  return errorRate < 0.01
    ? { done: true, detail: null, trace: null }
    : notDone(
        `Killing one api instance at 30 s makes ${percentText(errorRate)} of the next 30 s of requests fail — ${failureCause(result, 30, 60, CONNECTION_CAUSE)}. Caddy keeps sending the dead replica its share.`,
      );
}

export const scaling: Mission = {
  id: 'scaling',
  number: 9,
  title: 'One is not enough',
  tagline: 'Survive 150 requests per second, and a crashed replica.',
  topics: ['Replicas', 'Load balancing', 'Health checks', 'Connection pools'],
  brief: [
    'The shop is about to be featured on a popular site: expect 150 requests per second. api runs as one replica with half a vCPU, and every request costs it 25 ms of CPU, so it serves about 20 requests per second. The rest wait in a queue, time out after 30 seconds, and the queue itself overflows at 1000.',
    'More replicas fix the arithmetic, but each replica keeps its own pool of 10 connections to Postgres, and Postgres accepts 100 in total. Too many replicas and the database answers "too many connections" instead. And when one replica crashes, Caddy has no way of knowing: it keeps sending that replica its share of the requests.',
    'Goal: at 150 requests per second the site answers with p95 under 250 ms and under 1% errors, and when one api replica is killed, fewer than 1% of the requests fail.',
  ],
  build(random, now) {
    const project = newProject(9, 'One is not enough', random, now);
    const host = addServer(project, random, 'web-1');
    allowPorts(host, 'cloudFirewall', [22, 80, 443], random);
    const caddy = addCaddy(project, random, { x: 60, y: 200 });
    const api = addApp(
      project,
      random,
      'api',
      { x: 380, y: 200 },
      { image: 'ghcr.io/acme/api:1.4' },
    );
    api.performance.cpuMsPerRequest = 25;
    const postgres = addPostgres(project, random, { x: 700, y: 200 });
    wire(project, random, api, postgres);
    routeTo(project, random, caddy, api, 'app.example.com');
    deploy(project, caddy, host, [publishPort(80), publishPort(443)]);
    deploy(project, api, host);
    deploy(project, postgres, host);
    addZone(project, random, 'hetzner-dns', [{ name: 'app', value: publicIp(host) }]);
    return project;
  },
  goals: [
    {
      id: 'load',
      text: 'At 150 rps api answers with p95 under 250 ms and under 1% errors',
      keep: false,
      check: loadGoal,
    },
    {
      id: 'replica-crash',
      text: 'Killing one api replica makes fewer than 1% of requests fail',
      keep: false,
      check: crashGoal,
    },
    {
      id: 'api-database',
      text: 'api still reaches postgres',
      keep: true,
      check: (graph) => dependencyWorks(graph, { service: 'api' }, { service: 'postgres' }),
    },
    {
      id: 'site-up',
      text: 'https://app.example.com still reaches api',
      keep: true,
      check: (graph) => reaches(graph, fromInternet('https://app.example.com'), { service: 'api' }),
    },
  ],
  hints: [
    'Open the Simulate tab in the bottom panel, choose Entry https://app.example.com/, set RPS to 150 and press play. The Requests chart fills with errors and Latency climbs: one replica serves about 20 requests per second.',
    'Select api and raise Replicas in its Settings tab. Each replica adds about 20 requests per second, so 150 needs at least 8. In the Deploy tab, Performance shows the DB pool: 10 connections per replica, and Postgres allows 100, so more than 10 replicas break the database (the Audit tab warns about it).',
    'Now try Chaos > Kill instance in the Simulate tab. Caddy keeps sending the dead replica its share of requests for the 5 seconds Docker needs to restart it, and a fixed 8 replicas leave no spare capacity either, so use 9 or 10.',
    "Select caddy, open its Networking tab, Load balancing section, and set Health checks to Passive: after the first failed requests Caddy stops sending to that replica for 30 seconds. With Active it probes api's Healthcheck path instead, which needs Healthcheck switched on in api's Settings tab, with a short Interval: a dead replica is only noticed after two intervals.",
  ],
  lessons: [
    {
      text: 'A service scales out by running more replicas behind a balancer, but the capacity of one instance is simple arithmetic: CPU time per request decides how many requests per second one vCPU serves. Compose runs a fixed number of replicas; it never adds or removes them on its own.',
      docsUrl: 'https://docs.docker.com/reference/compose-file/deploy/#replicas',
    },
    {
      text: 'Every instance keeps its own connection pool, so scaling the app multiplies the connections. Once replicas × pool size pass max_connections, the database refuses new connections and requests fail with 500.',
      docsUrl: 'https://www.postgresql.org/docs/current/runtime-config-connection.html',
    },
    {
      text: "A proxy sends requests to a dead upstream until a health check tells it not to. Docker's own healthcheck only labels a container unhealthy; Caddy's passive and active health checks are what take it out of rotation.",
      docsUrl: 'https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#health-checks',
    },
    {
      text: 'Autoscaling adds and removes replicas by CPU load. It needs an orchestrator, such as the Kubernetes Horizontal Pod Autoscaler or ECS; plain compose does not do it.',
      docsUrl:
        'https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/',
    },
  ],
};
