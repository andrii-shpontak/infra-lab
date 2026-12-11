import {
  addApp,
  addCaddy,
  addPostgres,
  addServer,
  addZone,
  allowPorts,
  deploy,
  fromInternet,
  newProject,
  publicIp,
  publishPort,
  routeTo,
  wire,
} from './builders';
import { auditClean, dependencyWorks, findService, reaches } from '../../engine/missions/checks';
import type { GoalResult, Mission } from '../../engine/missions/types';
import type { Environment, InfraGraph } from '../../engine/model/types';

const stagingOf = (graph: InfraGraph): Environment | undefined =>
  graph.environments.find((environment) => environment.tier === 'staging');

const NO_STAGING: GoalResult = {
  done: false,
  detail: 'There is no staging environment yet.',
  trace: null,
};

const AUDIT_RULES_FOR_STAGING = [
  'shared-secret',
  'cross-environment-connection',
  'environments-share-network',
  'port-conflict',
  'route-not-reachable',
];

export const staging: Mission = {
  id: 'staging',
  number: 6,
  title: 'Staging next to production',
  tagline: 'A safe copy that cannot hurt production.',
  topics: ['Environments', 'Isolation', 'Secrets', 'DNS'],
  brief: [
    'The shop runs on app-1 (203.0.113.2): Caddy, api and Postgres, served at https://api.example.com. Before the next release you want a staging copy to break things in. Copying is easy. Copying safely is the lesson.',
    "A careless staging can hurt production in four ways. If it shares a server's ports, one of the two Caddys won't start. If it shares a Docker network, the name postgres can resolve to production's database. If it shares secrets, a leak from staging unlocks production. And if it keeps production's routes, requests for api.example.com can end up in the wrong place. The Audit tab checks all of these.",
    'Create a staging environment with its own api and postgres, reachable at https://api.stage.example.com, and keep the audit clean. Production keeps serving https://api.example.com the whole time.',
  ],
  build(random, now) {
    const project = newProject(6, 'Staging next to production', random, now);
    const host = addServer(project, random, 'app-1');
    allowPorts(host, 'cloudFirewall', [22, 80, 443], random);
    const caddy = addCaddy(project, random, { x: 60, y: 200 });
    const api = addApp(
      project,
      random,
      'api',
      { x: 380, y: 200 },
      {
        image: 'ghcr.io/acme/api:1.4',
        variables: [{ key: 'JWT_SECRET', value: random.secret(32), secret: true }],
      },
    );
    const postgres = addPostgres(project, random, { x: 700, y: 200 });
    wire(project, random, api, postgres);
    routeTo(project, random, caddy, api, 'api.example.com');
    deploy(project, caddy, host, [publishPort(80), publishPort(443)]);
    deploy(project, api, host);
    deploy(project, postgres, host);
    addZone(project, random, 'cloudflare', [{ name: 'api', value: publicIp(host) }]);
    return project;
  },
  goals: [
    {
      id: 'staging-exists',
      text: 'A staging environment has its own api and postgres',
      keep: false,
      check(graph) {
        const environment = stagingOf(graph);
        if (environment === undefined) return NO_STAGING;
        for (const name of ['api', 'postgres']) {
          if (findService(graph, name, environment.name) === undefined) {
            return {
              done: false,
              detail: `${environment.name} has no ${name} yet.`,
              trace: null,
            };
          }
        }
        return { done: true, detail: null, trace: null };
      },
    },
    {
      id: 'staging-url',
      text: 'https://api.stage.example.com reaches the staging api',
      keep: false,
      check(graph) {
        const environment = stagingOf(graph);
        if (environment === undefined) return NO_STAGING;
        return reaches(graph, fromInternet('https://api.stage.example.com'), {
          service: 'api',
          environment: environment.name,
        });
      },
    },
    {
      id: 'staging-database',
      text: 'The staging api reaches the staging postgres',
      keep: false,
      check(graph) {
        const environment = stagingOf(graph);
        if (environment === undefined) return NO_STAGING;
        return dependencyWorks(
          graph,
          { service: 'api', environment: environment.name },
          { service: 'postgres', environment: environment.name },
        );
      },
    },
    {
      id: 'audit-clean',
      text: 'The audit finds no shared secrets, shared networks, port conflicts, cross-environment connections or dead routes',
      keep: false,
      check: (graph) =>
        stagingOf(graph) === undefined ? NO_STAGING : auditClean(graph, AUDIT_RULES_FOR_STAGING),
    },
    {
      id: 'production-up',
      text: 'https://api.example.com still reaches the production api',
      keep: true,
      check: (graph) =>
        reaches(graph, fromInternet('https://api.example.com'), {
          service: 'api',
          environment: 'production',
        }),
    },
  ],
  hints: [
    'Open the environment dropdown in the top bar (it shows production) and choose New environment…. Name it staging, set Tier to Staging and Copy services from to production.',
    'Under "Deploy copies to" choose New servers. Staging then gets its own server with its own IP, Docker network and firewall rules, so nothing collides with production. Create it, then open the Audit tab.',
    'A copy is an exact copy, and that is the trap. Staging Caddy still routes api.example.com, and the secrets are the same as production. In staging, change the Caddy route host to api.stage.example.com (Networking tab) and generate new values for JWT_SECRET and POSTGRES_PASSWORD (Variables tab, the Generate value button).',
    "Open the example.com zone, add an A record named api.stage and point it at the new staging server's IP (the server card shows it). Trace https://api.stage.example.com from the Internet, then check that the Audit has nothing left.",
  ],
  lessons: [
    {
      text: 'Compose isolates copies of a stack by project name: each project gets its own network and container names. Without that, two stacks on one server share names and ports.',
      docsUrl: 'https://docs.docker.com/compose/how-tos/project-name/',
    },
    {
      text: "Docker's embedded DNS knows nothing about environments. When two containers named postgres share a network, the name can resolve to either one.",
      docsUrl: 'https://docs.docker.com/engine/network/#dns-services',
    },
    {
      text: 'Give every environment its own secrets. A leak from the less protected environment must not unlock the more important one.',
      docsUrl: 'https://docs.docker.com/compose/how-tos/environment-variables/best-practices/',
    },
    {
      text: 'A proxy chooses a route by the site address in the request. Each environment needs its own host name, such as api.stage.example.com, and a DNS record that points at the right server.',
      docsUrl: 'https://caddyserver.com/docs/caddyfile/concepts#addresses',
    },
    {
      text: 'A new subdomain is one more A record in the zone. It is a literal IP, so it must be updated whenever the server it points at changes.',
      docsUrl: 'https://developers.cloudflare.com/dns/manage-dns-records/how-to/create-subdomain/',
    },
  ],
};
