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
const RPS = 60;
const DURATION_SEC = 120;
const DEPLOY_AT_SEC = 20;

const MIGRATION_CAUSE = {
  '500': 'old instances query a schema the migration already changed',
};
const BROKEN_CAUSE = { '500': 'the new release fails the requests it receives' };

const notDone = (detail: string): GoalResult => ({ done: false, detail, trace: null });
const done: GoalResult = { done: true, detail: null, trace: null };

function deployRun(graph: InfraGraph, broken: boolean) {
  const api = findService(graph, 'api');
  if (api === undefined) return null;
  return simulateLoad(graph, {
    entry: ENTRY,
    rps: RPS,
    durationSec: DURATION_SEC,
    commands: [{ atSec: DEPLOY_AT_SEC, command: { kind: 'deploy', nodeId: api.id, broken } }],
  });
}

function releaseText(graph: InfraGraph): string {
  const api = findService(graph, 'api');
  if (api?.kind !== 'app') return 'The release';
  return `${api.release.strategy} with a ${api.release.migration} migration`;
}

function gateNote(graph: InfraGraph): string {
  const api = findService(graph, 'api');
  const caddy = findService(graph, 'caddy');
  if (api?.kind !== 'app' || api.healthcheck === null) return '';
  if (caddy?.kind !== 'proxy' || caddy.loadBalancing.healthChecks === 'active') return '';
  return ' api has a Healthcheck, but a Docker healthcheck only labels the container: set caddy Health checks to Active so the proxy stops sending requests to instances that are not ready.';
}

function cleanDeploy(graph: InfraGraph): GoalResult {
  const result = deployRun(graph, false);
  if (result === null) return notDone("api doesn't exist.");
  const { errorRate } = result.window(0, DURATION_SEC);
  const finished = result.events.some((event) => event.text.startsWith('Deploy of api finished'));
  if (errorRate >= 0.005) {
    return notDone(
      `Deploying at ${String(RPS)} rps (${releaseText(graph)}) drops ${percentText(errorRate)} of the requests (${failureCause(result, 0, DURATION_SEC, MIGRATION_CAUSE)}); the limit is 0.5%.${gateNote(graph)}`,
    );
  }
  return finished ? done : notDone('The deploy does not finish within two minutes.');
}

function brokenRelease(graph: InfraGraph): GoalResult {
  const result = deployRun(graph, true);
  if (result === null) return notDone("api doesn't exist.");
  const { errorRate } = result.window(0, DURATION_SEC);
  const rolledBack = result.events.some((event) => event.text.startsWith('Rolled back api'));
  if (errorRate >= 0.02) {
    return notDone(
      `A broken release (${releaseText(graph)}) fails ${percentText(errorRate)} of the requests (${failureCause(result, 0, DURATION_SEC, BROKEN_CAUSE)}); the limit is 2%.${gateNote(graph)}`,
    );
  }
  return rolledBack ? done : notDone('The broken release is never rolled back.');
}

export const zeroDowntime: Mission = {
  id: 'zero-downtime',
  number: 10,
  title: 'Deploy without dropping requests',
  tagline: 'Ship a release while 60 requests per second keep arriving.',
  topics: ['Deploy strategies', 'Health checks', 'Database migrations', 'Rollback'],
  brief: [
    'api runs as three replicas and takes 60 requests per second. Every deploy is a plain docker compose up -d: it stops all the old containers and starts the new ones, and for about ten seconds nothing answers. Customers see 502s on every release.',
    'The next release also carries a database migration that renames a column. As configured it is a breaking one: the moment it runs, the version that is still running fails every query that touches the table, until its containers are replaced.',
    'Goal: a normal deploy at 60 rps drops fewer than 0.5% of the requests and finishes, and a broken release never reaches users: under 2% errors, and the deploy is rolled back. The release keeps its migration, and api keeps its database.',
  ],
  build(random, now) {
    const project = newProject(10, 'Deploy without dropping requests', random, now);
    const host = addServer(project, random, 'web-1');
    allowPorts(host, 'cloudFirewall', [22, 80, 443], random);
    const caddy = addCaddy(project, random, { x: 60, y: 200 });
    const api = addApp(
      project,
      random,
      'api',
      { x: 380, y: 200 },
      { image: 'ghcr.io/acme/api:2.0' },
    );
    api.replicas = 3;
    api.release = { strategy: 'recreate', migration: 'breaking' };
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
      id: 'clean-deploy',
      text: 'A deploy at 60 rps drops under 0.5% of requests and finishes',
      keep: false,
      check: cleanDeploy,
    },
    {
      id: 'broken-release',
      text: 'A broken release causes under 2% errors and is rolled back',
      keep: false,
      check: brokenRelease,
    },
    {
      id: 'migration-kept',
      text: 'The release still changes the database schema',
      keep: true,
      check(graph) {
        const api = findService(graph, 'api');
        return api?.kind === 'app' && api.release.migration !== 'none'
          ? done
          : notDone('The release has no migration any more: that is not solving the problem.');
      },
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
    'Open the Simulate tab, set RPS to 60, tick the Deploy section for api and press its button. Watch the Requests chart: the default strategy, recreate, stops all three replicas and the 502s last until the new ones listen.',
    'Select api and open its Deploy tab, Release section. Strategy decides how old and new instances overlap: rolling replaces them one at a time, blue-green starts a whole new set and switches, canary tries one instance on a tenth of the traffic first.',
    "A strategy alone is not enough. Without a Healthcheck (api, Settings tab) nothing knows when a new instance is ready: it starts taking requests the moment its container starts, ten seconds before the process listens. Switch Healthcheck on. But a Docker healthcheck only labels the container: caddy keeps sending requests to a starting or broken one. Open caddy's Networking tab, Load balancing section, and set Health checks to Active so Caddy probes the healthcheck path and skips instances that fail it.",
    'Last piece: Release > Migration. breaking breaks the old version for as long as it is still running; expand-contract splits the change so that both versions work against the same schema. Then deploy with the box for a broken release ticked and read the timeline for the rollback.',
  ],
  lessons: [
    {
      text: 'docker compose up -d recreates a changed service: it stops the old containers and starts new ones, so there is a gap. Rolling updates and blue-green switches are what orchestrators such as Kubernetes, Swarm or tools like docker rollout add.',
      docsUrl: 'https://docs.docker.com/reference/cli/docker/compose/up/',
    },
    {
      text: 'A rolling update only helps if something in front of the instances knows when a new one is ready. A Docker healthcheck alone only labels the container: it does not take it out of Docker DNS or out of a proxy. What gates traffic is the proxy (Caddy active health checks, Traefik skipping unhealthy containers) or a cluster (Kubernetes readiness probes); a rollout tool such as docker rollout or Swarm additionally waits for the new container to be healthy before it stops the old one.',
      docsUrl:
        'https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#active-health-checks',
    },
    {
      text: 'Kubernetes deployments roll out gradually and can be rolled back; blue-green and canary are patterns built on top of the same ideas, trading extra capacity or a slower rollout for lower risk.',
      docsUrl: 'https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#strategy',
    },
    {
      text: 'While a rollout runs, two versions of your code share one database. A migration must work for both: add first (expand), switch the code, remove later (contract). A breaking migration forces downtime or errors.',
      docsUrl: 'https://www.prisma.io/dataguide/types/relational/expand-and-contract-pattern',
    },
    {
      text: 'A rollback restores the old code, not the old schema. If a breaking migration already ran, the old version may keep failing, which is one more reason to prefer expand-contract.',
      docsUrl:
        'https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#rolling-back-a-deployment',
    },
  ],
};
