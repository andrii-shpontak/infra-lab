import {
  createDnsZone,
  createEmptyProject,
  createHost,
  createKubernetesCluster,
  createNode,
  createPrivateNetwork,
} from '../../engine/graph/factories';
import type { NewNodeSpec } from '../../engine/graph/factories';
import { connect } from '../../engine/graph/operations';
import { addHost, addNetwork, attachHost, placeService } from '../../engine/graph/topology';
import { runScenario } from '../../engine/simulation';
import type { ErrorKind, ScenarioResult, SimCommand } from '../../engine/simulation/types';
import type {
  AppNode,
  DatabaseNode,
  DnsProvider,
  Host,
  HostProvider,
  KubernetesCluster,
  InfraGraph,
  InfraNode,
  LabProject,
  ListenAddress,
  ListenSpec,
  PortPublish,
  ProxyNode,
  Variable,
} from '../../engine/model/types';
import { reachesServer, withPublicIp } from '../../engine/missions/checks';
import type { MissionGoal } from '../../engine/missions/types';
import type { Random } from '../../engine/random';
import type { TraceRequest } from '../../engine/reachability/types';

/** An address no server in a project gets, so firewall rules for "the world" and "my laptop" differ. */
export const LAPTOP_IP = '192.0.2.10';

export const sshFromLaptop = (ip: string): TraceRequest => ({
  source: { kind: 'laptop', ip: LAPTOP_IP },
  target: `ssh root@${ip}`,
});

export const fromInternet = (target: string): TraceRequest => ({
  source: { kind: 'internet' },
  target,
});

export const publishPort = (
  hostPort: number,
  containerPort: number = hostPort,
  hostAddress = '0.0.0.0',
): PortPublish => ({ hostAddress, hostPort, containerPort, protocol: 'tcp' });

const RULE_NAMES: Readonly<Record<number, string>> = {
  22: 'SSH',
  80: 'HTTP',
  443: 'HTTPS',
  3000: 'App',
  5432: 'PostgreSQL',
  8080: 'Admin',
};

export function newProject(number: number, title: string, random: Random, now: Date): LabProject {
  return createEmptyProject(`Mission ${String(number)}: ${title}`, random, now);
}

export function environmentIdOf(project: LabProject): string {
  const [environment] = project.graph.environments;
  if (environment === undefined) throw new Error('Expected a production environment');
  return environment.id;
}

export function addServer(
  project: LabProject,
  random: Random,
  name: string,
  provider: HostProvider = 'hetzner',
): Host {
  const host = createHost(provider, project.graph, random);
  host.name = name;
  addHost(project.graph, host);
  return host;
}

/** Turns the firewall on and allows each port from `source`; everything else is dropped. */
export function allowPorts(
  host: Host,
  layer: 'cloudFirewall' | 'hostFirewall',
  ports: readonly number[],
  random: Random,
  source = '0.0.0.0/0',
): void {
  const firewall = host[layer];
  firewall.enabled = true;
  for (const port of ports) {
    firewall.inbound.push({
      id: random.id(),
      ports: { from: port, to: port },
      protocol: 'tcp',
      source,
      description: RULE_NAMES[port] ?? `Port ${String(port)}`,
    });
  }
}

function addNode(
  project: LabProject,
  random: Random,
  spec: NewNodeSpec,
  name: string,
  at: { x: number; y: number },
): InfraNode {
  const node = createNode(spec, project.graph, random, environmentIdOf(project));
  node.name = name;
  project.graph.nodes.push(node);
  project.layout[node.id] = at;
  return node;
}

export function addApp(
  project: LabProject,
  random: Random,
  name: string,
  at: { x: number; y: number },
  options: { image?: string; listen?: ListenSpec[]; variables?: Variable[] } = {},
): AppNode {
  const node = addNode(project, random, { kind: 'app' }, name, at);
  if (node.kind !== 'app') throw new Error('Expected an app node');
  if (options.image !== undefined) node.source = { type: 'image', image: options.image };
  if (options.listen !== undefined) node.listen = options.listen;
  if (options.variables !== undefined) node.variables.push(...options.variables);
  return node;
}

export function addPostgres(
  project: LabProject,
  random: Random,
  at: { x: number; y: number },
): DatabaseNode {
  const node = addNode(project, random, { kind: 'database', engine: 'postgres' }, 'postgres', at);
  if (node.kind !== 'database') throw new Error('Expected a database node');
  return node;
}

export function addCaddy(
  project: LabProject,
  random: Random,
  at: { x: number; y: number },
): ProxyNode {
  const node = addNode(project, random, { kind: 'proxy', engine: 'caddy' }, 'caddy', at);
  if (node.kind !== 'proxy') throw new Error('Expected a proxy node');
  return node;
}

export function addNginx(
  project: LabProject,
  random: Random,
  at: { x: number; y: number },
): ProxyNode {
  const node = addNode(project, random, { kind: 'proxy', engine: 'nginx' }, 'nginx', at);
  if (node.kind !== 'proxy') throw new Error('Expected a proxy node');
  return node;
}

export function deploy(
  project: LabProject,
  node: InfraNode,
  host: Host,
  publish: PortPublish[] = [],
): void {
  const result = placeService(project.graph, node.id, host.id);
  if (!result.ok) throw new Error(`Mission placement failed: ${result.reason}`);
  if (node.placement) node.placement.publish = publish;
}

export function wire(project: LabProject, random: Random, from: InfraNode, to: InfraNode): void {
  const result = connect(project.graph, from.id, to.id, random);
  if (!result.ok) throw new Error(`Mission wiring failed: ${result.reason}`);
}

/** A route from `proxy` to `target` for `host`, wired like the Routes list in the Networking tab does. */
export function routeTo(
  project: LabProject,
  random: Random,
  proxy: ProxyNode,
  target: InfraNode,
  host: string,
): void {
  wire(project, random, proxy, target);
  const route = proxy.routes.find((candidate) => candidate.targetId === target.id);
  if (route === undefined) throw new Error('Expected a route');
  route.host = host;
}

export function addZone(
  project: LabProject,
  random: Random,
  provider: DnsProvider,
  records: readonly { name: string; value: string }[],
): void {
  const zone = createDnsZone(provider, project.graph, random);
  for (const record of records) {
    zone.records.push({
      id: random.id(),
      name: record.name,
      type: 'A',
      value: record.value,
      ttl: provider === 'cloudflare' ? 1 : 300,
      proxied: false,
    });
  }
  project.graph.dnsZones.push(zone);
}

export function publicIp(host: Host): string {
  if (host.publicIp === null) throw new Error(`${host.name} has no public IP`);
  return host.publicIp;
}

export const sshGoal = (hostName: string): MissionGoal => ({
  id: 'ssh',
  text: `SSH to ${hostName} from your laptop keeps working`,
  keep: true,
  check: (graph) =>
    withPublicIp(graph, hostName, (ip) => reachesServer(graph, sshFromLaptop(ip), hostName)),
});

/**
 * The server and app of the first three missions: `web-1` on Hetzner with a
 * Cloud Firewall that allows `ports`, and `hello` listening on port 3000.
 */
export function addWebServerWithHello(
  project: LabProject,
  random: Random,
  options: { ports: readonly number[]; publish: PortPublish[]; listenAddress: ListenAddress },
): { host: Host; hello: AppNode } {
  const host = addServer(project, random, 'web-1');
  allowPorts(host, 'cloudFirewall', options.ports, random);
  const hello = addApp(
    project,
    random,
    'hello',
    { x: 80, y: 140 },
    {
      image: 'ghcr.io/acme/hello:1.0',
      listen: [{ address: options.listenAddress, port: 3000, protocol: 'http' }],
    },
  );
  deploy(project, hello, host, options.publish);
  return { host, hello };
}

/** Joins `hosts` to one new Hetzner private network. */
export function addPrivateNetwork(project: LabProject, random: Random, hosts: Host[]): void {
  const network = createPrivateNetwork('vpc', 'hetzner', project.graph, random);
  addNetwork(project.graph, network);
  for (const host of hosts) attachHost(project.graph, host.id, network.id);
}

export function privateIp(host: Host): string {
  const iface = host.interfaces[0];
  if (iface === undefined) throw new Error(`${host.name} has no private address`);
  return iface.ip;
}

/** A steady load from the internet, simulated; the goals of the runtime missions read their numbers from it. */
export function simulateLoad(
  graph: InfraGraph,
  load: {
    entry: string;
    rps: number;
    durationSec: number;
    commands?: { atSec: number; command: SimCommand }[];
  },
): ScenarioResult {
  const [environment] = graph.environments;
  return runScenario(graph, {
    config: {
      environmentId: environment?.id ?? '',
      entry: load.entry,
      rps: load.rps,
      pattern: 'steady',
      seed: 7,
    },
    durationSec: load.durationSec,
    commands: load.commands ?? [],
  });
}

const ERROR_CAUSES: Record<ErrorKind, string> = {
  '500': 'the service answers with an error',
  '502': 'no healthy instance to send to',
  '503': 'the instances are full or not ready for requests',
  '504': 'requests waited 30 s in the queue',
  unreachable: 'the request never reaches a server',
};

/**
 * "mostly 502: no healthy instance to send to" for the errors in a time window. A mission passes
 * its own cause for a kind when the generic one hides what the learner has to fix.
 */
export function failureCause(
  result: ScenarioResult,
  fromSec: number,
  toSec: number,
  causes: Partial<Record<ErrorKind, string>> = {},
): string {
  const totals: Record<ErrorKind, number> = {
    '500': 0,
    '502': 0,
    '503': 0,
    '504': 0,
    unreachable: 0,
  };
  for (const sample of result.samples) {
    if (sample.t < fromSec || sample.t >= toSec) continue;
    for (const kind of Object.keys(totals) as ErrorKind[]) totals[kind] += sample.errors[kind];
  }
  const [dominant] = (Object.entries(totals) as [ErrorKind, number][]).sort((a, b) => b[1] - a[1]);
  if (dominant === undefined || dominant[1] === 0) return 'mostly errors';
  const [kind] = dominant;
  return `mostly ${kind}: ${causes[kind] ?? ERROR_CAUSES[kind]}`;
}

export const percentText = (rate: number): string => `${(rate * 100).toFixed(rate < 0.1 ? 1 : 0)}%`;

export function addCloudflared(
  project: LabProject,
  random: Random,
  at: { x: number; y: number },
): ProxyNode {
  const node = addNode(
    project,
    random,
    { kind: 'proxy', engine: 'cloudflared' },
    'cloudflared',
    at,
  );
  if (node.kind !== 'proxy') throw new Error('Expected a proxy node');
  return node;
}

export function addCluster(
  project: LabProject,
  random: Random,
  options: Partial<
    Pick<KubernetesCluster, 'cni' | 'ingressController' | 'metricsServer' | 'certManager'>
  > = {},
): Host {
  const host = createKubernetesCluster('k3s', project.graph, random);
  if (host.kubernetes === null) throw new Error('Expected cluster settings');
  Object.assign(host.kubernetes, options);
  addHost(project.graph, host);
  return host;
}

export function addIngress(
  project: LabProject,
  random: Random,
  at: { x: number; y: number },
): ProxyNode {
  const node = addNode(project, random, { kind: 'proxy', engine: 'ingress' }, 'ingress', at);
  if (node.kind !== 'proxy') throw new Error('Expected a proxy node');
  return node;
}

export function addWorker(
  project: LabProject,
  random: Random,
  name: string,
  at: { x: number; y: number },
): AppNode {
  return addApp(project, random, name, at, { image: `ghcr.io/acme/${name}:1.0`, listen: [] });
}

export function addApiStack(
  project: LabProject,
  random: Random,
  host: Host,
  domain: string,
): { caddy: ProxyNode; api: AppNode; postgres: DatabaseNode } {
  allowPorts(host, 'cloudFirewall', [22, 80, 443], random);
  const caddy = addCaddy(project, random, { x: 60, y: 200 });
  const api = addApp(project, random, 'api', { x: 380, y: 200 }, { image: 'ghcr.io/acme/api:1.0' });
  const postgres = addPostgres(project, random, { x: 700, y: 200 });
  routeTo(project, random, caddy, api, domain);
  wire(project, random, api, postgres);
  deploy(project, caddy, host, [publishPort(80), publishPort(443)]);
  deploy(project, api, host);
  deploy(project, postgres, host);
  addZone(project, random, 'hetzner-dns', [{ name: 'app', value: publicIp(host) }]);
  return { caddy, api, postgres };
}
