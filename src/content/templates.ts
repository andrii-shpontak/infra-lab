import { connect } from '../engine/graph/operations';
import {
  createDnsZone,
  createEmptyProject,
  createHost,
  createNode,
  createPrivateNetwork,
} from '../engine/graph/factories';
import { addHost, addNetwork, attachHost, placeService } from '../engine/graph/topology';
import type { Random } from '../engine/random';
import type {
  AppNode,
  Host,
  HostProvider,
  InfraNode,
  LabProject,
  NodeId,
  PortPublish,
} from '../engine/model/types';

export interface ProjectTemplate {
  id: 'blank' | 'node-postgres' | 'fullstack' | 'multi-cloud';
  name: string;
  description: string;
  build(random: Random, now: Date): LabProject;
}

function environmentOf(project: LabProject): string {
  const [environment] = project.graph.environments;
  if (environment === undefined) throw new Error('Expected a production environment');
  return environment.id;
}

function place(project: LabProject, nodeId: NodeId, x: number, y: number): void {
  project.layout[nodeId] = { x, y };
}

function addApp(project: LabProject, random: Random, name: string): AppNode {
  const node = createNode({ kind: 'app' }, project.graph, random, environmentOf(project));
  if (node.kind !== 'app') throw new Error('Expected an app node');
  node.name = name;
  project.graph.nodes.push(node);
  return node;
}

function mustConnect(project: LabProject, from: NodeId, to: NodeId, random: Random): void {
  const result = connect(project.graph, from, to, random);
  if (!result.ok) throw new Error(`Template wiring failed: ${result.reason}`);
}

function addServer(
  project: LabProject,
  random: Random,
  provider: HostProvider,
  name: string,
  region?: string,
): Host {
  const host = createHost(provider, project.graph, random);
  host.name = name;
  if (region !== undefined) host.region = region;
  addHost(project.graph, host);
  return host;
}

function mustPlace(
  project: LabProject,
  node: InfraNode,
  host: Host,
  publish: PortPublish[] = [],
): void {
  const result = placeService(project.graph, node.id, host.id);
  if (!result.ok) throw new Error(`Template placement failed: ${result.reason}`);
  if (node.placement) node.placement.publish = publish;
}

const publishWeb = (): PortPublish[] => [
  { hostAddress: '0.0.0.0', hostPort: 80, containerPort: 80, protocol: 'tcp' },
  { hostAddress: '0.0.0.0', hostPort: 443, containerPort: 443, protocol: 'tcp' },
];

export const PROJECT_TEMPLATES: readonly ProjectTemplate[] = [
  {
    id: 'blank',
    name: 'Blank project',
    description: 'An empty canvas.',
    build: (random, now) => createEmptyProject('Blank project', random, now),
  },
  {
    id: 'node-postgres',
    name: 'Node + Postgres',
    description: 'An API service that reads its database connection from a Postgres variable.',
    build(random, now) {
      const project = createEmptyProject('Node + Postgres', random, now);
      const api = addApp(project, random, 'api');
      const postgres = createNode(
        { kind: 'database', engine: 'postgres' },
        project.graph,
        random,
        environmentOf(project),
      );
      project.graph.nodes.push(postgres);
      mustConnect(project, api.id, postgres.id, random);
      place(project, api.id, 80, 140);
      place(project, postgres.id, 420, 140);
      return project;
    },
  },
  {
    id: 'fullstack',
    name: 'Full stack',
    description:
      'A Caddy proxy in front of a web frontend and an API backed by Postgres and Redis.',
    build(random, now) {
      const project = createEmptyProject('Full stack', random, now);
      const caddy = createNode(
        { kind: 'proxy', engine: 'caddy' },
        project.graph,
        random,
        environmentOf(project),
      );
      project.graph.nodes.push(caddy);
      const web = addApp(project, random, 'web');
      web.source = { type: 'image', image: 'nginx:alpine' };
      web.variables = [];
      web.listen = [{ address: '0.0.0.0', port: 80, protocol: 'http' }];
      const api = addApp(project, random, 'api');
      const postgres = createNode(
        { kind: 'database', engine: 'postgres' },
        project.graph,
        random,
        environmentOf(project),
      );
      project.graph.nodes.push(postgres);
      const redis = createNode(
        { kind: 'database', engine: 'redis' },
        project.graph,
        random,
        environmentOf(project),
      );
      project.graph.nodes.push(redis);

      mustConnect(project, caddy.id, web.id, random);
      mustConnect(project, caddy.id, api.id, random);
      mustConnect(project, api.id, postgres.id, random);
      mustConnect(project, api.id, redis.id, random);

      place(project, caddy.id, 60, 200);
      place(project, web.id, 380, 60);
      place(project, api.id, 380, 340);
      place(project, postgres.id, 720, 260);
      place(project, redis.id, 720, 420);

      const host = addServer(project, random, 'hetzner', 'app-1');
      for (const node of project.graph.nodes) {
        mustPlace(project, node, host, node.id === caddy.id ? publishWeb() : []);
      }
      return project;
    },
  },
  {
    id: 'multi-cloud',
    name: 'Two clouds, one app',
    description:
      'Caddy and an API on AWS, Postgres on Hetzner, joined by a WireGuard network and fronted by Cloudflare DNS.',
    build(random, now) {
      const project = createEmptyProject('Two clouds, one app', random, now);
      const caddy = createNode(
        { kind: 'proxy', engine: 'caddy' },
        project.graph,
        random,
        environmentOf(project),
      );
      project.graph.nodes.push(caddy);
      const api = addApp(project, random, 'api');
      const postgres = createNode(
        { kind: 'database', engine: 'postgres' },
        project.graph,
        random,
        environmentOf(project),
      );
      project.graph.nodes.push(postgres);
      mustConnect(project, caddy.id, api.id, random);
      mustConnect(project, api.id, postgres.id, random);
      if (caddy.kind === 'proxy') {
        for (const route of caddy.routes) route.host = 'api.example.com';
      }

      const app1 = addServer(project, random, 'aws', 'app-1', 'eu-central-1');
      const db1 = addServer(project, random, 'hetzner', 'db-1', 'fsn1');
      app1.cloudFirewall.inbound.push(
        {
          id: random.id(),
          ports: { from: 80, to: 80 },
          protocol: 'tcp',
          source: '0.0.0.0/0',
          description: 'HTTP',
        },
        {
          id: random.id(),
          ports: { from: 443, to: 443 },
          protocol: 'tcp',
          source: '0.0.0.0/0',
          description: 'HTTPS',
        },
      );
      mustPlace(project, caddy, app1, publishWeb());
      mustPlace(project, api, app1);
      mustPlace(project, postgres, db1);

      const wg = createPrivateNetwork('wireguard', null, project.graph, random);
      addNetwork(project.graph, wg);
      for (const host of [app1, db1]) {
        const result = attachHost(project.graph, host.id, wg.id);
        if (!result.ok) throw new Error(`Template wiring failed: ${result.reason}`);
      }

      const zone = createDnsZone('cloudflare', project.graph, random);
      for (const name of ['@', 'api']) {
        zone.records.push({
          id: random.id(),
          name,
          type: 'A',
          value: app1.publicIp ?? '',
          ttl: 1,
          proxied: true,
        });
      }
      project.graph.dnsZones.push(zone);

      place(project, caddy.id, 60, 160);
      place(project, api.id, 380, 160);
      place(project, postgres.id, 700, 160);
      return project;
    },
  },
];
