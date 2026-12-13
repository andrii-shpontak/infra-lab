import { parse } from 'yaml';
import { generateProject } from '../generators';
import { publishAddressProblem } from '../graph/validation';
import { isCluster, kubernetesAddresses } from '../graph/kubernetes';
import type { Environment, Host, InfraGraph, InfraNode, PortPublish } from '../model/types';
import { parseCidr } from '../net/ipv4';
import { bridgeName, columns, hash, hex } from './format';
import { containerLogs, splitTail } from './logs';
import { dockerInspect, dockerStats, dockerSystemDf } from './resourceCommands';
import { hostMemory } from '../resources/memory';
import { containerState } from '../resources/state';
import { currentHost, failure, output, type TerminalContext, type TerminalResult } from './types';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** Refuses when there is no server to run on: the laptop, or an AWS-managed box without a shell. */
export function onServer(
  ctx: TerminalContext,
  command: string,
): { host: Host } | { result: TerminalResult } {
  const host = currentHost(ctx);
  if (host === null) {
    return {
      result: failure(
        `bash: ${command}: command not found`,
        `This is your laptop, not one of the project's servers, so it has no ${command} for them. Pick a server in the host list above the prompt.`,
      ),
    };
  }
  return { host };
}

export interface Listener {
  address: string;
  port: number;
  process: string;
  pid: number;
}

const published = (host: Host, node: InfraNode): PortPublish[] =>
  (node.placement?.publish ?? []).filter(
    (publish) => publish.protocol === 'tcp' && publishAddressProblem(host, publish) === null,
  );

/** What `ss -tlnp` would list: system daemons plus every port a started container publishes. */
export function listenersOf(ctx: TerminalContext, host: Host): Listener[] {
  const graph = ctx.project.graph;
  const result: Listener[] = [
    { address: '0.0.0.0', port: 22, process: 'sshd', pid: 700 + (hash(host.id) % 200) },
    { address: '127.0.0.53%lo', port: 53, process: 'systemd-resolve', pid: 600 },
  ];
  if (isCluster(host)) {
    result.push({ address: '*', port: 10250, process: 'kubelet', pid: 900 });
    const controller = host.kubernetes.ingressController;
    if (controller !== null) {
      for (const port of [80, 443]) {
        result.push({
          address: '0.0.0.0',
          port,
          process: controller === 'traefik' ? 'traefik' : 'nginx',
          pid: 1500 + port,
        });
      }
    }
    for (const nodePort of kubernetesAddresses(graph).nodePorts.values()) {
      result.push({ address: '0.0.0.0', port: nodePort, process: 'kube-proxy', pid: 950 });
    }
  }
  graph.nodes.forEach((node, index) => {
    if (node.placement?.hostId !== host.id) return;
    for (const publish of published(host, node)) {
      result.push({
        address: publish.hostAddress,
        port: publish.hostPort,
        process: 'docker-proxy',
        pid: 2000 + index * 4,
      });
    }
  });
  return result.sort((a, b) => a.port - b.port || a.address.localeCompare(b.address));
}

export function ss(ctx: TerminalContext, args: string[]): TerminalResult {
  const target = onServer(ctx, 'ss');
  if ('result' in target) return target.result;
  const showProcess = args.some((arg) => /^-[a-z]*p/.test(arg));
  const header = ['State', 'Recv-Q', 'Send-Q', 'Local Address:Port', 'Peer Address:Port'];
  const rows = [showProcess ? [...header, 'Process'] : header];
  for (const listener of listenersOf(ctx, target.host)) {
    const addresses = listener.address === '0.0.0.0' ? ['0.0.0.0', '[::]'] : [listener.address];
    addresses.forEach((address, offset) => {
      const row = [
        'LISTEN',
        '0',
        '4096',
        `${address}:${String(listener.port)}`,
        address === '[::]' ? '[::]:*' : '0.0.0.0:*',
      ];
      if (showProcess) {
        row.push(
          `users:(("${listener.process}",pid=${String(listener.pid + offset)},fd=${String(3 + offset)}))`,
        );
      }
      rows.push(row);
    });
  }
  return output(columns(rows));
}

function generatedFor(ctx: TerminalContext, host: Host) {
  return generateProject(ctx.project).files.filter((file) => file.hostId === host.id);
}

function activeEnvironment(ctx: TerminalContext): Environment | undefined {
  const { environments } = ctx.project.graph;
  return (
    environments.find((environment) => environment.id === ctx.environmentId) ?? environments[0]
  );
}

const basename = (path: string): string => path.split('/').pop() ?? path;

export function cat(ctx: TerminalContext, args: string[]): TerminalResult {
  const path = args.find((arg) => !arg.startsWith('-'));
  if (path === undefined) return output('');
  const host = currentHost(ctx);
  const files = host === null ? [] : generatedFor(ctx, host);
  const active = activeEnvironment(ctx);
  const wanted = basename(path);
  const matches = files.filter((file) => basename(file.path) === wanted);
  const file = matches.find((candidate) => candidate.environmentId === active?.id) ?? matches[0];
  if (file !== undefined) return output(file.content.replace(/\n$/, ''));
  const names = [...new Set(files.map((candidate) => basename(candidate.path)))];
  return failure(
    `cat: ${path}: No such file or directory`,
    host === null
      ? 'This is your laptop, not a server: the generated configs live on the servers. Pick a server in the host list.'
      : names.length === 0
        ? `Nothing is deployed on ${host.name}, so no config files exist there yet.`
        : `${host.name} has these generated files: ${names.join(', ')} (the same ones the Config view shows).`,
  );
}

interface Container {
  environment: Environment;
  node: InfraNode;
  name: string;
  /** The compose service name; a sidecar shares its database's node. */
  service: string;
  sidecar: boolean;
  image: string;
  command: string;
  healthy: boolean;
  ports: string;
  status: string;
}

function portText(publish: PortPublish): string[] {
  const base = `${publish.hostAddress}:${String(publish.hostPort)}->${String(publish.containerPort)}/${publish.protocol}`;
  return publish.hostAddress === '0.0.0.0'
    ? [
        base,
        `[::]:${String(publish.hostPort)}->${String(publish.containerPort)}/${publish.protocol}`,
      ]
    : [base];
}

function composeImages(ctx: TerminalContext, host: Host, environment: Environment) {
  const file = generatedFor(ctx, host).find(
    (candidate) =>
      candidate.environmentId === environment.id &&
      basename(candidate.path) === 'docker-compose.yml',
  );
  const images = new Map<string, { image: string; command: string | null }>();
  if (file === undefined) return images;
  const document: unknown = parse(file.content);
  const services = isRecord(document) ? document['services'] : null;
  if (!isRecord(services)) return images;
  for (const [name, service] of Object.entries(services)) {
    if (!isRecord(service)) continue;
    const image = service['image'];
    const command = service['command'];
    images.set(name, {
      image: typeof image === 'string' ? image : `${environment.name}-${name}`,
      command: typeof command === 'string' ? command : null,
    });
  }
  return images;
}

/** Named volumes as `docker volume ls` shows them: the compose project (the environment) prefixes each name. */
export function volumeNames(ctx: TerminalContext, host: Host): string[] {
  const graph = ctx.project.graph;
  const names: string[] = [];
  for (const environment of graph.environments) {
    const onHost = graph.nodes.filter(
      (node) => node.environmentId === environment.id && node.placement?.hostId === host.id,
    );
    if (onHost.length === 0) continue;
    const file = generatedFor(ctx, host).find(
      (candidate) =>
        candidate.environmentId === environment.id &&
        basename(candidate.path) === 'docker-compose.yml',
    );
    const document: unknown = file === undefined ? null : parse(file.content);
    const declared =
      isRecord(document) && isRecord(document['volumes']) ? Object.keys(document['volumes']) : [];
    for (const volume of declared) names.push(`${environment.name}_${volume}`);
  }
  return names;
}

const truncate = (text: string, length: number): string =>
  text.length > length ? `${text.slice(0, length - 1)}…` : text;

function statusOf(graph: InfraGraph, node: InfraNode, killed: boolean, healthy: boolean): string {
  if (killed) return 'Restarting (137) 8 seconds ago';
  const state = containerState(graph, node);
  if (state.status === 'restarting') return `Restarting (${String(state.exitCode)}) 8 seconds ago`;
  return healthy ? 'Up 2 days (healthy)' : 'Up 2 days';
}

/** Containers that actually started: a service whose publication Docker refuses never runs. */
function containersOn(ctx: TerminalContext, host: Host): Container[] {
  const graph = ctx.project.graph;
  const result: Container[] = [];
  const { sidecars } = hostMemory(graph, host);
  const killed = new Set(
    hostMemory(graph, host)
      .containers.filter((container) => container.killedBy !== null)
      .map((container) => container.name),
  );
  for (const environment of graph.environments) {
    const images = composeImages(ctx, host, environment);
    for (const node of graph.nodes) {
      if (node.environmentId !== environment.id || node.placement?.hostId !== host.id) continue;
      if (node.placement.publish.some((p) => publishAddressProblem(host, p) !== null)) continue;
      const info = images.get(node.name);
      const replicas = node.kind === 'app' ? Math.max(1, node.replicas) : 1;
      for (let index = 1; index <= replicas; index += 1) {
        const hostPorts = index === 1 ? node.placement.publish.flatMap(portText) : [];
        const internal = node.listen
          .filter((listen) => !node.placement?.publish.some((p) => p.containerPort === listen.port))
          .map((listen) => `${String(listen.port)}/tcp`);
        const name = `${environment.name}-${node.name}-${String(index)}`;
        const healthy = node.kind === 'app' && node.healthcheck !== null;
        result.push({
          environment,
          node,
          name,
          service: node.name,
          sidecar: false,
          image: info?.image ?? node.name,
          command: `"${truncate(info?.command ?? 'docker-entrypoint.sh', 20)}"`,
          healthy,
          ports: [...hostPorts, ...internal].join(', '),
          status: statusOf(graph, node, killed.has(name), healthy),
        });
      }
    }
    for (const sidecar of sidecars.filter((c) => c.node.environmentId === environment.id)) {
      const info = images.get(sidecar.service);
      result.push({
        environment,
        node: sidecar.node,
        name: sidecar.name,
        service: sidecar.service,
        sidecar: true,
        image: info?.image ?? sidecar.service,
        command: `"${truncate(info?.command ?? '/init.sh', 20)}"`,
        healthy: false,
        ports: '',
        status: 'Up 2 days',
      });
    }
  }
  return result;
}

const notOnCluster = (host: Host, command: string): TerminalResult | null =>
  isCluster(host)
    ? failure(
        `bash: ${command}: command not found`,
        `${host.name} is a Kubernetes cluster: its containers run under containerd and are managed with kubectl, e.g. kubectl get pods -n <environment>.`,
      )
    : null;

function dockerLogs(
  ctx: TerminalContext,
  host: Host,
  containers: Container[],
  args: string[],
): TerminalResult {
  const { tail, rest } = splitTail(args, true);
  const name = rest.find((arg) => !arg.startsWith('-'));
  if (name === undefined) {
    return failure(
      '"docker logs" requires exactly 1 argument.',
      'Usage: docker logs [--tail N] <container>. Container names come from docker ps.',
    );
  }
  const active = activeEnvironment(ctx);
  const matches = containers.filter(
    (container) => container.name === name || container.service === name,
  );
  const found = matches.find((container) => container.environment.id === active?.id) ?? matches[0];
  if (found === undefined) {
    const elsewhere = ctx.project.graph.nodes.find((node) => node.name === name);
    const where = ctx.project.graph.hosts.find((h) => h.id === elsewhere?.placement?.hostId);
    return failure(
      `Error response from daemon: No such container: ${name}`,
      where === undefined
        ? `${host.name} runs no container called ${name}. docker ps lists what runs here.`
        : where.id === host.id
          ? `${name} is placed on ${host.name} but never started: Docker refused its port publication, so there is no container to read logs from.`
          : `${name} runs on ${where.name}, not on ${host.name}. Pick ${where.name} in the host list to read its logs.`,
    );
  }
  if (found.sidecar) {
    return output(
      `# note: the model writes no log lines for ${found.service}; it only shows up in docker ps and docker stats.`,
    );
  }
  const lines = containerLogs(ctx.project.graph, found.node, { simEvents: ctx.simEvents ?? null });
  return output((tail === null ? lines : lines.slice(Math.max(0, lines.length - tail))).join('\n'));
}

export function docker(ctx: TerminalContext, args: string[]): TerminalResult {
  const target = onServer(ctx, 'docker');
  if ('result' in target) return target.result;
  const { host } = target;
  const refused = notOnCluster(host, 'docker');
  if (refused) return refused;
  const [sub, second] = args.filter((arg) => !arg.startsWith('-'));
  const containers = containersOn(ctx, host);
  if (args[0] === 'logs') return dockerLogs(ctx, host, containers, args.slice(1));
  if (sub === 'stats') return dockerStats(ctx, host, args.slice(args.indexOf('stats') + 1));
  if (sub === 'inspect') return dockerInspect(ctx, host, args.slice(args.indexOf('inspect') + 1));
  if (sub === 'system' && second === 'df') return dockerSystemDf(ctx, host, volumeNames(ctx, host));
  const idOf = (container: Container): string => hex(container.name, 12);

  if (sub === 'ps') {
    const rows = [['CONTAINER ID', 'IMAGE', 'COMMAND', 'CREATED', 'STATUS', 'PORTS', 'NAMES']];
    for (const container of containers) {
      rows.push([
        idOf(container),
        container.image,
        container.command,
        '2 days ago',
        container.status,
        container.ports,
        container.name,
      ]);
    }
    return output(columns(rows));
  }
  if (sub === 'network' && second === 'ls') {
    const rows = [['NETWORK ID', 'NAME', 'DRIVER', 'SCOPE']];
    for (const name of ['bridge', 'host', 'none']) {
      rows.push([
        hex(`${host.id}:${name}`, 12),
        name,
        name === 'bridge' ? 'bridge' : name === 'host' ? 'host' : 'null',
        'local',
      ]);
    }
    const seen = new Set<string>();
    for (const container of containers) {
      for (const id of container.node.placement?.dockerNetworkIds ?? []) {
        const network = host.dockerNetworks.find((candidate) => candidate.id === id);
        if (network === undefined) continue;
        const name = `${container.environment.name}_${network.name}`;
        if (seen.has(name)) continue;
        seen.add(name);
        rows.push([hex(network.id, 12), name, 'bridge', 'local']);
      }
    }
    return output(columns(rows));
  }
  if (sub === 'volume' && second === 'ls') {
    return output(
      columns([
        ['DRIVER', 'VOLUME NAME'],
        ...volumeNames(ctx, host).map((name) => ['local', name]),
      ]),
    );
  }
  if (sub === 'compose' && second === 'ps') {
    const environment = activeEnvironment(ctx);
    const rows = [['NAME', 'IMAGE', 'COMMAND', 'SERVICE', 'CREATED', 'STATUS', 'PORTS']];
    for (const container of containers.filter((c) => c.environment.id === environment?.id)) {
      rows.push([
        container.name,
        container.image,
        container.command,
        container.service,
        '2 days ago',
        container.status,
        container.ports,
      ]);
    }
    return output(columns(rows));
  }
  return failure(
    `docker: '${[sub, second].filter((word) => word !== undefined).join(' ')}' is not supported here.`,
    'This terminal answers docker ps, logs, stats, inspect, network ls, volume ls, system df and compose ps; they read the same placements as the Topology view.',
  );
}

function ruleText(rule: Host['hostFirewall']['inbound'][number]): string[] {
  const ports =
    rule.ports.from === rule.ports.to
      ? String(rule.ports.from)
      : `${String(rule.ports.from)}:${String(rule.ports.to)}`;
  const source = rule.source === '0.0.0.0/0' ? 'Anywhere' : rule.source.replace(/\/32$/, '');
  return [`${ports}/${rule.protocol}`, 'ALLOW IN', source];
}

export function ufw(ctx: TerminalContext, args: string[]): TerminalResult {
  const target = onServer(ctx, 'ufw');
  if ('result' in target) return target.result;
  const { host } = target;
  if (args[0] !== 'status') {
    return failure(
      `ERROR: unsupported ufw command: ${args.join(' ')}`,
      'This terminal only reads the firewall (ufw status verbose); edit the rules in the server inspector.',
    );
  }
  const firewall = host.hostFirewall;
  if (!firewall.enabled) {
    return output(
      'Status: inactive\n# note: with ufw off the server accepts everything its cloud firewall lets through.',
    );
  }
  const lines = [
    'Status: active',
    'Logging: on (low)',
    'Default: deny (incoming), allow (outgoing), disabled (routed)',
    'New profiles: skip',
    '',
    columns([
      ['To', 'Action', 'From'],
      ['--', '------', '----'],
      ...firewall.inbound.map(ruleText),
    ]),
  ];
  const covered = (port: number): boolean =>
    firewall.inbound.some(
      (rule) => rule.protocol === 'tcp' && rule.ports.from <= port && port <= rule.ports.to,
    );
  const bypassed = listenersOf(ctx, host).filter(
    (listener) =>
      listener.process === 'docker-proxy' &&
      listener.address === '0.0.0.0' &&
      !covered(listener.port),
  );
  if (bypassed.length > 0) {
    const ports = [...new Set(bypassed.map((listener) => listener.port))].join(', ');
    lines.push(
      `# note: Docker publishes ${ports} through its own iptables rules, which run before ufw, so ufw does not block them.`,
    );
  }
  return output(lines.join('\n'));
}

const prefixOf = (cidr: string): number => parseCidr(cidr)?.prefix ?? 24;

export function ipAddr(ctx: TerminalContext): TerminalResult {
  const host = currentHost(ctx);
  if (host === null) {
    return output(
      [
        '1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 qdisc noqueue state UNKNOWN',
        '    inet 127.0.0.1/8 scope host lo',
        '2: wlp2s0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP',
        `    inet ${ctx.laptopIp}/24 scope global wlp2s0`,
      ].join('\n'),
    );
  }
  const graph = ctx.project.graph;
  const lines = [
    '1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 qdisc noqueue state UNKNOWN',
    '    inet 127.0.0.1/8 scope host lo',
  ];
  let index = 2;
  const add = (name: string, address: string): void => {
    lines.push(
      `${String(index)}: ${name}: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc fq_codel state UP`,
      `    inet ${address} scope global ${name}`,
    );
    index += 1;
  };
  const aws = host.provider === 'aws';
  if (!aws && host.publicIp !== null) add('eth0', `${host.publicIp}/32`);
  host.interfaces.forEach((iface, position) => {
    const network = graph.networks.find((candidate) => candidate.id === iface.networkId);
    const cidr = network?.subnets.find((s) => s.id === iface.subnetId)?.cidr ?? network?.cidr ?? '';
    const name =
      network?.kind === 'wireguard'
        ? 'wg0'
        : aws
          ? `ens${String(5 + position)}`
          : host.provider === 'hetzner'
            ? 'enp7s0'
            : host.provider === 'digitalocean'
              ? 'eth1'
              : 'enp3s0';
    add(name, `${iface.ip}/${String(prefixOf(cidr))}`);
  });
  if (!isCluster(host)) {
    add('docker0', '172.17.0.1/16');
    for (const network of host.dockerNetworks) {
      const base = parseCidr(network.cidr);
      if (base === null) continue;
      const gateway = [24, 16, 8, 0].map((shift) => ((base.network + 1) >>> shift) & 255).join('.');
      add(bridgeName(network.id), `${gateway}/${String(base.prefix)}`);
    }
  }
  return output(lines.join('\n'));
}

/** The node a published port on this server forwards to, when `127.0.0.1:port` would reach one. */
export function loopbackTarget(ctx: TerminalContext, port: number): InfraNode | null {
  const host = currentHost(ctx);
  if (host === null) return null;
  return (
    ctx.project.graph.nodes.find(
      (node) =>
        node.placement?.hostId === host.id &&
        published(host, node).some(
          (publish) =>
            publish.hostPort === port &&
            (publish.hostAddress === '0.0.0.0' || publish.hostAddress === '127.0.0.1'),
        ),
    ) ?? null
  );
}
