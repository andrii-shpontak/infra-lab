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
import {
  blocked,
  findService,
  hostOf,
  reaches,
  routedPrivately,
  withPublicIp,
} from '../../engine/missions/checks';
import type { Mission } from '../../engine/missions/types';

export const twoMachines: Mission = {
  id: 'two-machines',
  number: 7,
  title: 'Two machines',
  tagline: 'Move the database to its own server, privately.',
  topics: ['Private networks', 'Docker across servers', 'Publish address'],
  brief: [
    'app-1 (203.0.113.2) is getting crowded: Caddy, api and Postgres share its 4 GB of memory. You created a second Hetzner server in the same region, db-1 (203.0.113.3), for the database. It is empty and has no private network yet.',
    "Moving Postgres is not just a drag and drop. Docker's name lookup works on one server only, so api can no longer find postgres by name once they live apart. And you would rather not send database traffic over the public internet, so the two servers need a private network, and Postgres needs to listen on that network and nowhere else.",
    "Goal: postgres runs on db-1, api reaches it over the private network, and db-1's port 5432 is closed to the internet. https://app.example.com keeps working.",
  ],
  build(random, now) {
    const project = newProject(7, 'Two machines', random, now);
    const app1 = addServer(project, random, 'app-1');
    allowPorts(app1, 'cloudFirewall', [22, 80, 443], random);
    addServer(project, random, 'db-1');
    const caddy = addCaddy(project, random, { x: 60, y: 200 });
    const api = addApp(
      project,
      random,
      'api',
      { x: 380, y: 200 },
      {
        image: 'ghcr.io/acme/api:1.4',
      },
    );
    const postgres = addPostgres(project, random, { x: 700, y: 200 });
    wire(project, random, api, postgres);
    routeTo(project, random, caddy, api, 'app.example.com');
    deploy(project, caddy, app1, [publishPort(80), publishPort(443)]);
    deploy(project, api, app1);
    deploy(project, postgres, app1);
    addZone(project, random, 'hetzner-dns', [{ name: 'app', value: publicIp(app1) }]);
    return project;
  },
  goals: [
    {
      id: 'separate-servers',
      text: 'postgres runs on a different server than api',
      keep: false,
      check(graph) {
        const api = findService(graph, 'api');
        const postgres = findService(graph, 'postgres');
        if (api === undefined || postgres === undefined) {
          return { done: false, detail: 'api or postgres is missing.', trace: null };
        }
        const apiHost = hostOf(graph, api);
        const postgresHost = hostOf(graph, postgres);
        if (apiHost === undefined || postgresHost === undefined) {
          return { done: false, detail: 'api and postgres both need to be deployed.', trace: null };
        }
        return apiHost.id === postgresHost.id
          ? {
              done: false,
              detail: `postgres still runs on ${apiHost.name}, like api.`,
              trace: null,
            }
          : { done: true, detail: null, trace: null };
      },
    },
    {
      id: 'private-link',
      text: 'api reaches postgres over a private network',
      keep: false,
      check: (graph) => routedPrivately(graph, { service: 'api' }, { service: 'postgres' }),
    },
    {
      id: 'db-closed',
      text: 'postgres on db-1 is closed to the internet (tcp://203.0.113.3:5432)',
      keep: false,
      check(graph) {
        const postgres = findService(graph, 'postgres');
        const host = postgres === undefined ? undefined : hostOf(graph, postgres);
        if (host?.name !== 'db-1') {
          return { done: false, detail: 'postgres is not running on db-1 yet.', trace: null };
        }
        return withPublicIp(graph, 'db-1', (ip) =>
          blocked(graph, fromInternet(`tcp://${ip}:5432`)),
        );
      },
    },
    {
      id: 'site-up',
      text: 'https://app.example.com still reaches api',
      keep: true,
      check: (graph) => reaches(graph, fromInternet('https://app.example.com'), { service: 'api' }),
    },
  ],
  hints: [
    "Select postgres, open its Deploy tab and choose db-1 as the Server. Then trace api's DATABASE_URL: Docker DNS can't see postgres from api, because they are on different servers.",
    "From the left panel add a Hetzner network (Networks section). Open each server's Networks tab and join both to it. Each server gets a private IP, shown on that tab.",
    "In postgres' Deploy tab publish port 5432 with Host address set to db-1's private IP, not 0.0.0.0. A publication on the private address is invisible from the public IP.",
    "api's DATABASE_URL is ${{postgres.DATABASE_URL}}, which contains the Docker name postgres. Replace it with postgresql://${{postgres.POSTGRES_USER}}:${{postgres.POSTGRES_PASSWORD}}@<db-1 private IP>:5432/${{postgres.POSTGRES_DB}}. Keep the ${{postgres...}} references so the dependency stays visible on the canvas.",
  ],
  lessons: [
    {
      text: "Docker's container names and networks are local to one server. To connect containers on two servers you need an address that both can reach: a private network IP or a public one.",
      docsUrl: 'https://docs.docker.com/engine/network/',
    },
    {
      text: "A private network gives each server an extra address that is not routable from the internet. Hetzner Cloud Firewalls apply to public traffic only, so what you publish on the private address is protected by the network's isolation, not by firewall rules.",
      docsUrl: 'https://docs.hetzner.com/networking/networks/overview/',
    },
    {
      text: 'docker run -p 10.0.0.3:5432:5432 publishes a port on one specific host address. Publishing on the private address keeps the database off the public one.',
      docsUrl: 'https://docs.docker.com/engine/network/port-publishing/',
    },
    {
      text: 'PostgreSQL accepts remote connections only when listen_addresses allows it and pg_hba.conf has a matching rule. Plan both when you move a database to its own server.',
      docsUrl: 'https://www.postgresql.org/docs/current/runtime-config-connection.html',
    },
  ],
};
