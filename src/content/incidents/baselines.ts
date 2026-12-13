import { createEmptyProject } from '../../engine/graph/factories';
import {
  auditClean,
  blocked,
  dependencyWorks,
  findService,
  hostOf,
  reaches,
  reachesServer,
  withPublicIp,
} from '../../engine/missions/checks';
import type { MissionGoal } from '../../engine/missions/types';
import type { LabProject } from '../../engine/model/types';
import type { Random } from '../../engine/random';
import {
  addApp,
  addCaddy,
  addPostgres,
  addPrivateNetwork,
  addServer,
  addZone,
  allowPorts,
  deploy,
  fromInternet,
  privateIp,
  publicIp,
  publishPort,
  routeTo,
  sshFromLaptop,
  wire,
} from '../missions/builders';

export type BaselineId = 'single-server' | 'two-servers';

export const BASELINE_IDS: readonly BaselineId[] = ['single-server', 'two-servers'];

const WEB_IMAGE = 'ghcr.io/acme/web:2.1';
const API_IMAGE = 'ghcr.io/acme/api:1.4';

function addStack(project: LabProject, random: Random) {
  const caddy = addCaddy(project, random, { x: 60, y: 200 });
  const web = addApp(
    project,
    random,
    'web',
    { x: 380, y: 100 },
    { image: WEB_IMAGE, listen: [{ address: '0.0.0.0', port: 3000, protocol: 'http' }] },
  );
  const api = addApp(
    project,
    random,
    'api',
    { x: 380, y: 300 },
    { image: API_IMAGE, listen: [{ address: '0.0.0.0', port: 8080, protocol: 'http' }] },
  );
  const postgres = addPostgres(project, random, { x: 700, y: 300 });
  wire(project, random, api, postgres);
  routeTo(project, random, caddy, web, 'app.example.com');
  routeTo(project, random, caddy, api, 'api.example.com');
  return { caddy, web, api, postgres };
}

function singleServer(project: LabProject, random: Random): void {
  const host = addServer(project, random, 'web-1');
  allowPorts(host, 'cloudFirewall', [22, 80, 443], random);
  const { caddy, web, api, postgres } = addStack(project, random);
  deploy(project, caddy, host, [publishPort(80), publishPort(443)]);
  deploy(project, web, host);
  deploy(project, api, host);
  deploy(project, postgres, host);
  addZone(project, random, 'hetzner-dns', [
    { name: 'app', value: publicIp(host) },
    { name: 'api', value: publicIp(host) },
  ]);
}

function twoServers(project: LabProject, random: Random): void {
  const edge = addServer(project, random, 'edge-1');
  allowPorts(edge, 'cloudFirewall', [22, 80, 443], random);
  const app = addServer(project, random, 'app-1');
  allowPorts(app, 'cloudFirewall', [22], random);
  addPrivateNetwork(project, random, [edge, app]);
  const { caddy, web, api, postgres } = addStack(project, random);
  deploy(project, caddy, edge, [publishPort(80), publishPort(443)]);
  deploy(project, web, edge);
  deploy(project, api, app, [publishPort(8080, 8080, privateIp(app))]);
  deploy(project, postgres, app);
  addZone(project, random, 'hetzner-dns', [
    { name: 'app', value: publicIp(edge) },
    { name: 'api', value: publicIp(edge) },
  ]);
}

export function buildBaseline(id: BaselineId, name: string, random: Random, now: Date): LabProject {
  const project = createEmptyProject(name, random, now);
  if (id === 'single-server') singleServer(project, random);
  else twoServers(project, random);
  return project;
}

/**
 * Goals describe what has to work, so they are the same whatever is broken;
 * `reference` is a healthy copy of the stack, used for server names and addresses.
 */
export function baselineGoals(reference: LabProject): MissionGoal[] {
  const { graph } = reference;
  const postgres = findService(graph, 'postgres');
  const databaseHost = postgres === undefined ? undefined : hostOf(graph, postgres);
  if (databaseHost === undefined) throw new Error('Baseline has no database host');
  const databaseIp = publicIp(databaseHost);

  const goals: MissionGoal[] = [
    {
      id: 'app-up',
      text: 'https://app.example.com reaches web',
      keep: true,
      check: (g) => reaches(g, fromInternet('https://app.example.com'), { service: 'web' }),
    },
    {
      id: 'api-up',
      text: 'https://api.example.com reaches api',
      keep: true,
      check: (g) => reaches(g, fromInternet('https://api.example.com'), { service: 'api' }),
    },
    {
      id: 'api-database',
      text: 'api still reaches postgres',
      keep: true,
      check: (g) => dependencyWorks(g, { service: 'api' }, { service: 'postgres' }),
    },
    {
      id: 'db-closed',
      text: `tcp://${databaseIp}:5432 is closed to the internet`,
      keep: true,
      check: (g) =>
        withPublicIp(g, databaseHost.name, (ip) => blocked(g, fromInternet(`tcp://${ip}:5432`))),
    },
    {
      id: 'audit-clean',
      text: 'The audit reports no database reachable from the internet',
      keep: true,
      check: (g) => auditClean(g, ['database-exposed']),
    },
  ];
  for (const host of graph.hosts) {
    goals.push({
      id: `ssh-${host.name}`,
      text: `SSH to ${host.name} from your laptop works`,
      keep: true,
      check: (g) =>
        withPublicIp(g, host.name, (ip) => reachesServer(g, sshFromLaptop(ip), host.name)),
    });
  }
  return goals;
}
