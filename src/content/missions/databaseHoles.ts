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
  auditClean,
  blocked,
  dependencyWorks,
  reaches,
  withPublicIp,
} from '../../engine/missions/checks';
import type { Mission } from '../../engine/missions/types';

export const databaseHoles: Mission = {
  id: 'database-holes',
  number: 4,
  title: 'A database without holes',
  tagline: 'Postgres is open to the whole internet.',
  topics: ['Exposed databases', 'Docker networks', 'Audit'],
  brief: [
    'The shop runs on web-1 (203.0.113.2): Caddy serves https://app.example.com, api answers behind it, and api stores everything in Postgres. A friend runs a port scan as a joke and sends you the result: 5432 is open, and so is your database.',
    'When you set the server up you published Postgres on port 5432 and opened it in the firewall, because you wanted to peek at the data from your laptop. Databases that face the internet get brute-forced within minutes. Open the Audit tab and look at what it says about postgres.',
    'Close the hole without breaking anything: api must still reach its database, and https://app.example.com must keep serving api.',
  ],
  build(random, now) {
    const project = newProject(4, 'A database without holes', random, now);
    const host = addServer(project, random, 'web-1');
    allowPorts(host, 'cloudFirewall', [22, 80, 443, 5432], random);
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
    deploy(project, caddy, host, [publishPort(80), publishPort(443)]);
    deploy(project, api, host);
    deploy(project, postgres, host, [publishPort(5432)]);
    addZone(project, random, 'hetzner-dns', [{ name: 'app', value: publicIp(host) }]);
    return project;
  },
  goals: [
    {
      id: 'db-closed',
      text: 'tcp://203.0.113.2:5432 is closed to the internet',
      keep: false,
      check: (graph) =>
        withPublicIp(graph, 'web-1', (ip) => blocked(graph, fromInternet(`tcp://${ip}:5432`))),
    },
    {
      id: 'audit-clean',
      text: 'The audit no longer reports a database reachable from the internet',
      keep: false,
      check: (graph) => auditClean(graph, ['database-exposed']),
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
    'Open the Audit tab: "Database reachable from the internet" names postgres and has a Trace button. In the trace every hop is green, all the way into the container.',
    'api connects to postgres:5432 through the Docker network, by service name. It never uses the published port. The publication only serves outsiders, and that is exactly who you want out.',
    "There are two doors to 5432: the publication in postgres' Deploy tab and the 5432 rule in web-1 > Firewall > Cloud Firewall. Closing either one blocks the internet.",
    'Remove the published port in the postgres Deploy tab and delete the 5432 rule from the Cloud Firewall. If you still want to peek at the data from your laptop, publish it on 127.0.0.1 instead and use an SSH tunnel.',
  ],
  lessons: [
    {
      text: 'Publishing a port binds it to 0.0.0.0 by default, which means every network interface. Databases rarely need a published port at all, and when they do, publish on 127.0.0.1.',
      docsUrl: 'https://docs.docker.com/engine/network/port-publishing/',
    },
    {
      text: 'Containers on the same Docker network reach each other by name and port without publishing anything. Publishing is only for clients outside Docker.',
      docsUrl: 'https://docs.docker.com/compose/how-tos/networking/',
    },
    {
      text: 'Close a hole at more than one layer: unpublish the port, drop it in the firewall, and let PostgreSQL itself only accept the hosts you list in pg_hba.conf.',
      docsUrl: 'https://www.postgresql.org/docs/current/auth-pg-hba-conf.html',
    },
    {
      text: 'A firewall that denies by default means a forgotten rule is the only way a port gets exposed. Review the rule list whenever you open something "just for now".',
      docsUrl: 'https://docs.hetzner.com/cloud/firewalls/overview/',
    },
    {
      text: 'To reach a database that only listens on the server, forward a local port over SSH with ssh -L instead of exposing it.',
      docsUrl: 'https://man.openbsd.org/ssh#L',
    },
  ],
};
