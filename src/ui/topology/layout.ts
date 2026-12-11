import type { Edge, Node } from '@xyflow/react';
import type ELK from 'elkjs/lib/elk.bundled.js';
import type { ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk.bundled.js';
import {
  HOST_PROVIDERS,
  DNS_PROVIDERS,
  containerAddresses,
  deriveEdges,
  fqdnOf,
  hostByEndpoint,
  hostByPublicIp,
  isCluster,
  kubernetesAddresses,
  nodesIn,
  publishConflicts,
  subnetPlacements,
  type CloudflareSettings,
  type Environment,
  type Firewall,
  type Host,
  type InfraGraph,
  type InfraNode,
  type NodeId,
} from '../../engine';
import { podCount, policyOverlay, spreadPods } from '../inspector/k8sLogic';

export const INTERNET_ID = 'internet';
export const UNDEPLOYED_ID = 'undeployed';
export const hostFlowId = (id: string): string => `host:${id}`;
export const serviceFlowId = (id: string): string => `service:${id}`;
export const networkFlowId = (id: string): string => `network:${id}`;
export const zoneFlowId = (id: string): string => `zone:${id}`;
export const k8sNodeFlowId = (hostId: string, index: number): string =>
  `k8snode:${hostId}:${String(index)}`;
export const CLOUDFLARE_ID = 'cloudflare';

export type InternetFlowNode = Node<Record<string, never>, 'internet'>;
export type RegionFlowNode = Node<{ title: string }, 'region'>;
export type UndeployedFlowNode = Node<Record<string, never>, 'undeployed'>;
export type HostFlowNode = Node<
  {
    name: string;
    kind: Host['kind'];
    subtitle: string;
    /** The DNS name of an ALB or RDS instance. */
    endpoint: string | null;
    badges: string[];
  },
  'host'
>;
export type ServiceFlowNode = Node<
  {
    name: string;
    kind: string;
    environmentId: string;
    environment: Environment | null;
    /** `Service type` chip of a service on a cluster, or `Ingress`. */
    k8sChip: string | null;
    /** Selected by a rule-less NetworkPolicy; the canvas shows it only in the policies mode. */
    denied: boolean;
    networks: string[];
    publishes: string[];
    conflicts: string[];
  },
  'service'
>;
export interface K8sPod {
  serviceId: string;
  name: string;
  environmentName: string;
}

export type K8sNodeFlowNode = Node<
  {
    hostId: string;
    index: number;
    name: string;
    cpu: number;
    memoryMb: number;
    pods: K8sPod[];
  },
  'k8sNode'
>;

export interface SubnetRow {
  id: string;
  text: string;
  isPublic: boolean;
  nat: boolean;
}

export type NetworkFlowNode = Node<
  { name: string; summary: string; internetGateway: boolean; subnets: SubnetRow[] },
  'network'
>;
export type CloudflareFlowNode = Node<
  { zones: { id: string; domain: string; chips: string[] }[] },
  'cloudflare'
>;
export type ZoneFlowNode = Node<
  { domain: string; provider: string; records: { id: string; text: string; warn: boolean }[] },
  'zone'
>;

export type TopologyFlowNode =
  | InternetFlowNode
  | RegionFlowNode
  | UndeployedFlowNode
  | HostFlowNode
  | ServiceFlowNode
  | K8sNodeFlowNode
  | NetworkFlowNode
  | ZoneFlowNode
  | CloudflareFlowNode;

export type TopologyEdgeKind =
  | 'internet'
  | 'attach'
  | 'dns'
  | 'dependency'
  | 'policy'
  | 'load-balancer'
  | 'cloudflare'
  | 'tunnel';
export type TopologyFlowEdge = Edge<{ kind: TopologyEdgeKind }>;

export interface TopologyLayout {
  nodes: TopologyFlowNode[];
  edges: TopologyFlowEdge[];
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Spec {
  id: string;
  parentId?: string;
  /** Leaves have a fixed size; groups take theirs from the layout of their children. */
  leafSize?: { width: number; height: number };
  layoutOptions?: Record<string, string>;
  make(box: Box): TopologyFlowNode;
}

const SERVICE_WIDTH = 240;
const LINE_HEIGHT = 16;
const SUBNET_ROW_HEIGHT = 20;
const POD_ROW_HEIGHT = 26;
const CLOUDFLARE_ZONE_HEIGHT = 38;
const GROUP_GAP = '40';
const LAYER_GAP = '64';

const groupPadding = (top: number): Record<string, string> => ({
  'elk.padding': `[top=${String(top)},left=14,bottom=14,right=14]`,
});

const plural = (count: number, word: string): string =>
  `${String(count)} ${word}${count === 1 ? '' : 's'}`;

function firewallBadge(label: string, firewall: Firewall): string {
  return firewall.enabled
    ? `${label}: ${plural(firewall.inbound.length, 'rule')}`
    : `${label}: off`;
}

function hostBadges(host: Host): string[] {
  if (isCluster(host)) {
    const { kubernetes } = host;
    return [
      `CNI ${kubernetes.cni}`,
      kubernetes.ingressController ?? 'no ingress controller',
      kubernetes.metricsServer ? 'metrics-server' : 'no metrics-server',
      firewallBadge('FW', host.cloudFirewall),
    ];
  }
  if (host.kind === 'load-balancer') {
    return [
      firewallBadge('SG', host.cloudFirewall),
      ...host.listeners.map((listener) =>
        listener.redirectToHttps
          ? `:${String(listener.port)} → https`
          : `:${String(listener.port)} ${listener.protocol}`,
      ),
    ];
  }
  if (host.kind === 'managed-database') {
    return [
      firewallBadge('SG', host.cloudFirewall),
      host.publiclyAccessible ? 'public' : 'private',
    ];
  }
  const info = HOST_PROVIDERS[host.provider];
  const badges: string[] = [];
  if (info.cloudFirewall !== 'none') {
    const label = host.provider === 'aws' ? 'SG' : 'FW';
    badges.push(firewallBadge(label, host.cloudFirewall));
  }
  badges.push(firewallBadge('ufw', host.hostFirewall));
  return badges;
}

function regionTitle(host: Host): string {
  const info = HOST_PROVIDERS[host.provider];
  if (host.provider === 'home') return info.label;
  const region = info.regions.find((r) => r.code === host.region);
  return `${info.label} · ${host.region}${region ? ` ${region.label}` : ''}`;
}

const SSL_LABEL: Record<CloudflareSettings['sslMode'], string> = {
  off: 'SSL Off',
  flexible: 'SSL Flexible',
  full: 'SSL Full',
  strict: 'SSL Full (strict)',
};

/** What the Cloudflare edge does for a zone: SSL mode, WAF and cache rules, the HTTPS redirect. */
export function cloudflareChips(settings: CloudflareSettings, tunnelOnly = false): string[] {
  // SSL mode governs the edge-to-origin hop, which a tunnel does not have.
  const chips = [tunnelOnly ? 'Tunnel' : SSL_LABEL[settings.sslMode]];
  if (settings.alwaysUseHttps) chips.push('Always HTTPS');
  if (settings.wafRules.length > 0) chips.push(`WAF ${String(settings.wafRules.length)}`);
  if (settings.cacheRules.length > 0) chips.push(`Cache ${String(settings.cacheRules.length)}`);
  return chips;
}

function subnetRows(network: InfraGraph['networks'][number]): SubnetRow[] {
  return network.subnets.map((subnet) => ({
    id: subnet.id,
    text: `${subnet.name} ${subnet.cidr} ${subnet.availabilityZone.slice(-2)}`,
    isPublic: subnet.route === 'internet-gateway',
    nat: network.natGatewaySubnetIds.includes(subnet.id),
  }));
}

const placedTunnels = (graph: InfraGraph): InfraNode[] =>
  graph.nodes.filter(
    (node) => node.kind === 'proxy' && node.engine === 'cloudflared' && node.placement !== null,
  );

function serviceSpec(
  node: InfraNode,
  graph: InfraGraph,
  parentId: string,
  addresses: ReturnType<typeof containerAddresses>,
  conflicts: Map<NodeId, string[]>,
  denied: ReadonlySet<NodeId>,
  addressesOfCluster: ReturnType<typeof kubernetesAddresses>,
): Spec {
  const host = graph.hosts.find((h) => h.id === node.placement?.hostId);
  const settings = node.placement?.kubernetes ?? null;
  const k8sChip =
    settings === null
      ? null
      : node.kind === 'proxy' && node.engine === 'ingress'
        ? 'Ingress'
        : settings.serviceType === 'NodePort'
          ? `NodePort ${String(addressesOfCluster.nodePorts.get(node.id) ?? '')}`.trim()
          : settings.serviceType;
  const networks = (addresses.get(node.id) ?? []).map((entry) => {
    const name = host?.dockerNetworks.find((n) => n.id === entry.dockerNetworkId)?.name ?? '?';
    return `${name} · ${entry.ip}`;
  });
  const publishes = (node.placement?.publish ?? []).map(
    (p) =>
      `${p.hostAddress}:${String(p.hostPort)} → ${String(p.containerPort)}${p.protocol === 'udp' ? '/udp' : ''}`,
  );
  const problems = conflicts.get(node.id) ?? [];
  const lines = networks.length + publishes.length + problems.length;
  const height = 58 + (lines > 0 ? 6 + lines * LINE_HEIGHT : 0);
  return {
    id: serviceFlowId(node.id),
    parentId,
    leafSize: { width: SERVICE_WIDTH, height },
    make: ({ x, y, width, height: h }) => ({
      id: serviceFlowId(node.id),
      type: 'service',
      parentId,
      position: { x, y },
      width,
      height: h,
      draggable: true,
      data: {
        name: node.name,
        kind: node.kind,
        environmentId: node.environmentId,
        environment: graph.environments.find((e) => e.id === node.environmentId) ?? null,
        k8sChip,
        denied: denied.has(node.id),
        networks,
        publishes,
        conflicts: problems,
      },
    }),
  };
}

/** Cloudflare zones that put the edge on a path: they proxy a record, or a tunnel connects to Cloudflare. */
function cloudflareEdgeZones(graph: InfraGraph): {
  zone: InfraGraph['dnsZones'][number];
  settings: CloudflareSettings;
  proxied: boolean;
  tunnelOnly: boolean;
}[] {
  const tunnels = placedTunnels(graph).length > 0;
  return graph.dnsZones.flatMap((zone) => {
    if (zone.cloudflare === null) return [];
    const proxied = zone.records.some((record) => record.proxied);
    const tunnelOnly =
      proxied &&
      zone.records.every((record) => !record.proxied || record.value.endsWith('.cfargotunnel.com'));
    return proxied || tunnels ? [{ zone, settings: zone.cloudflare, proxied, tunnelOnly }] : [];
  });
}

const isIngress = (node: InfraNode): boolean => node.kind === 'proxy' && node.engine === 'ingress';

interface PolicyLink {
  id: string;
  source: NodeId;
  target: NodeId;
  /** `null` when some rule allows every port. */
  ports: Set<number> | null;
  fromIngress: boolean;
}

/** NetworkPolicies of every namespace, resolved to the service cards they connect. */
function policyView(graph: InfraGraph): { denied: Set<NodeId>; links: PolicyLink[] } {
  const denied = new Set<NodeId>();
  const links = new Map<string, PolicyLink>();
  const link = (source: NodeId, target: NodeId, ports: number[], fromIngress: boolean): void => {
    const id = `policy:${source}:${target}`;
    const existing = links.get(id);
    if (existing === undefined) {
      links.set(id, {
        id,
        source,
        target,
        ports: ports.length === 0 ? null : new Set(ports),
        fromIngress,
      });
      return;
    }
    if (existing.ports !== null) {
      if (ports.length === 0) existing.ports = null;
      else for (const port of ports) existing.ports.add(port);
    }
  };
  for (const environment of graph.environments) {
    const members = nodesIn(graph, environment.id).filter((node) =>
      graph.hosts.some((host) => host.id === node.placement?.hostId && isCluster(host)),
    );
    const pods = new Map(
      members.filter((node) => !isIngress(node)).map((node) => [node.name, node]),
    );
    const ingresses = members.filter(isIngress);
    const overlay = policyOverlay(graph, environment.id, [...pods.keys()]);
    for (const name of overlay.denied) {
      const node = pods.get(name);
      if (node) denied.add(node.id);
    }
    for (const line of overlay.lines) {
      const from = pods.get(line.from);
      const to = pods.get(line.to);
      if (from && to) link(from.id, to.id, line.ports, false);
    }
    for (const name of overlay.fromIngress) {
      const to = pods.get(name);
      if (!to) continue;
      for (const ingress of ingresses) link(ingress.id, to.id, [], true);
    }
  }
  return { denied, links: [...links.values()] };
}

/** The worker nodes of a cluster, each holding the pods the scheduler would deal to it. */
function clusterNodeSpecs(
  graph: InfraGraph,
  host: Host,
  parentId: string,
  addresses: ReturnType<typeof kubernetesAddresses>,
): Spec[] {
  const nodes = addresses.nodes.get(host.id) ?? [];
  const workloads = graph.nodes
    .filter((node) => node.placement?.hostId === host.id && !isIngress(node))
    .map((node) => ({ key: node, pods: podCount(node) }));
  const placed = spreadPods(workloads, nodes.length);
  return nodes.map((clusterNode, index): Spec => {
    const id = k8sNodeFlowId(host.id, index);
    const pods = (placed[index] ?? []).map((service) => ({
      serviceId: service.id,
      name: service.name,
      environmentName: graph.environments.find((e) => e.id === service.environmentId)?.name ?? '',
    }));
    const rows = Math.max(1, Math.ceil(new Set(pods.map((pod) => pod.serviceId)).size / 2));
    return {
      id,
      parentId,
      leafSize: { width: SERVICE_WIDTH, height: 46 + rows * POD_ROW_HEIGHT },
      make: ({ x, y, width, height }) => ({
        id,
        type: 'k8sNode',
        parentId,
        position: { x, y },
        width,
        height,
        draggable: false,
        data: {
          hostId: host.id,
          index,
          name: clusterNode.name,
          cpu: clusterNode.cpu,
          memoryMb: clusterNode.memoryMb,
          pods,
        },
      }),
    };
  });
}

function buildSpecs(graph: InfraGraph): Spec[] {
  const addresses = containerAddresses(graph);
  const clusterAddresses = kubernetesAddresses(graph);
  const { denied } = policyView(graph);
  const conflicts = new Map<NodeId, string[]>();
  for (const conflict of publishConflicts(graph)) {
    for (const id of conflict.nodeIds) {
      conflicts.set(id, [...(conflicts.get(id) ?? []), conflict.message]);
    }
  }

  const specs: Spec[] = [];
  const fixed = (
    id: string,
    width: number,
    height: number,
    make: (box: Box) => TopologyFlowNode,
  ): void => {
    specs.push({ id, leafSize: { width, height }, make });
  };

  fixed(INTERNET_ID, 120, 44, ({ x, y, width, height }) => ({
    id: INTERNET_ID,
    type: 'internet',
    position: { x, y },
    width,
    height,
    draggable: false,
    data: {},
  }));

  for (const zone of graph.dnsZones) {
    const records = zone.records.map((record) => {
      const proxied = record.proxied ? ' (proxied)' : '';
      return {
        id: record.id,
        text: `${fqdnOf(zone, record)} ${record.type} ${record.value}${proxied}`,
        warn: record.type === 'A' && hostByPublicIp(graph, record.value) === null,
      };
    });
    const id = zoneFlowId(zone.id);
    fixed(id, 340, 58 + Math.max(records.length, 1) * LINE_HEIGHT, ({ x, y, width, height }) => ({
      id,
      type: 'zone',
      position: { x, y },
      width,
      height,
      draggable: false,
      data: { domain: zone.domain, provider: DNS_PROVIDERS[zone.provider].label, records },
    }));
  }

  const edgeZones = cloudflareEdgeZones(graph);
  if (edgeZones.length > 0) {
    const zones = edgeZones.map(({ zone, settings, tunnelOnly }) => ({
      id: zone.id,
      domain: zone.domain,
      chips: cloudflareChips(settings, tunnelOnly),
    }));
    fixed(
      CLOUDFLARE_ID,
      300,
      52 + zones.length * CLOUDFLARE_ZONE_HEIGHT,
      ({ x, y, width, height }) => ({
        id: CLOUDFLARE_ID,
        type: 'cloudflare',
        position: { x, y },
        width,
        height,
        draggable: false,
        data: { zones },
      }),
    );
  }

  for (const network of graph.networks) {
    const id = networkFlowId(network.id);
    const kind = network.kind === 'wireguard' ? 'WireGuard' : 'VPC';
    const subnets = subnetRows(network);
    fixed(id, 300, 64 + subnets.length * SUBNET_ROW_HEIGHT, ({ x, y, width, height }) => ({
      id,
      type: 'network',
      position: { x, y },
      width,
      height,
      draggable: false,
      data: {
        name: network.name,
        summary: `${kind} · ${network.cidr}`,
        internetGateway: network.internetGateway,
        subnets,
      },
    }));
  }

  const regions = new Map<string, Host[]>();
  for (const host of graph.hosts) {
    const key = `${host.provider}:${host.region}`;
    regions.set(key, [...(regions.get(key) ?? []), host]);
  }
  for (const [key, hosts] of regions) {
    const regionId = `region:${key}`;
    const first = hosts[0];
    if (!first) continue;
    const title = regionTitle(first);
    specs.push({
      id: regionId,
      layoutOptions: groupPadding(48),
      make: ({ x, y, width, height }) => ({
        id: regionId,
        type: 'region',
        position: { x, y },
        width,
        height,
        draggable: false,
        data: { title },
      }),
    });
    for (const host of hosts) {
      const info = HOST_PROVIDERS[host.provider];
      const id = hostFlowId(host.id);
      specs.push({
        id,
        parentId: regionId,
        layoutOptions: {
          ...groupPadding(host.kind === 'load-balancer' ? 96 : 100),
          'elk.nodeSize.constraints': 'MINIMUM_SIZE',
          'elk.nodeSize.minimum': `(${String(SERVICE_WIDTH + 28)}, ${host.kind === 'load-balancer' ? '110' : '120'})`,
        },
        make: ({ x, y, width, height }) => ({
          id,
          type: 'host',
          parentId: regionId,
          position: { x, y },
          width,
          height,
          draggable: false,
          data: {
            name: host.name,
            kind: host.kind,
            subtitle: isCluster(host)
              ? `${host.kubernetes.distribution.toUpperCase()} ${host.kubernetes.version} · ${host.publicIp ?? 'no public IP'}`
              : host.kind === 'server'
                ? `${info.machineLabel} · ${host.publicIp ?? 'no public IP'}`
                : host.kind === 'load-balancer'
                  ? 'Application Load Balancer'
                  : 'RDS database',
            endpoint: host.endpoint,
            badges: hostBadges(host),
          },
        }),
      });
      if (isCluster(host)) specs.push(...clusterNodeSpecs(graph, host, id, clusterAddresses));
    }
  }

  // An empty group would only take up room; unplacing a service stays possible from its Deploy tab.
  if (graph.nodes.some((node) => node.placement === null)) {
    specs.push({
      id: UNDEPLOYED_ID,
      layoutOptions: {
        ...groupPadding(60),
        'elk.nodeSize.constraints': 'MINIMUM_SIZE',
        'elk.nodeSize.minimum': `(${String(SERVICE_WIDTH + 28)}, 100)`,
      },
      make: ({ x, y, width, height }) => ({
        id: UNDEPLOYED_ID,
        type: 'undeployed',
        position: { x, y },
        width,
        height,
        draggable: false,
        data: {},
      }),
    });
  }

  for (const node of graph.nodes) {
    const host = node.placement ? graph.hosts.find((h) => h.id === node.placement?.hostId) : null;
    const parentId = host ? hostFlowId(host.id) : UNDEPLOYED_ID;
    specs.push(serviceSpec(node, graph, parentId, addresses, conflicts, denied, clusterAddresses));
  }
  return specs;
}

const edgeLabelStyle = {
  labelStyle: { fill: '#c9c9d6', fontSize: 11 },
  labelBgStyle: { fill: '#11111a' },
  labelBgPadding: [6, 3] as [number, number],
  labelBgBorderRadius: 4,
};

function buildEdges(graph: InfraGraph): TopologyFlowEdge[] {
  const edges: TopologyFlowEdge[] = [];

  for (const host of graph.hosts) {
    if (host.publicIp !== null) {
      edges.push({
        id: `internet:${host.id}`,
        source: INTERNET_ID,
        target: hostFlowId(host.id),
        label: host.publicIp,
        selectable: false,
        data: { kind: 'internet' },
        style: { stroke: '#38bdf8', strokeWidth: 1.75 },
        ...edgeLabelStyle,
      });
    } else if (host.kind !== 'server') {
      const facing = subnetPlacements(graph, host).some(
        ({ network, subnet }) => network.internetGateway && subnet.route === 'internet-gateway',
      );
      if (facing && (host.kind === 'load-balancer' || host.publiclyAccessible)) {
        edges.push({
          id: `internet:${host.id}`,
          source: INTERNET_ID,
          target: hostFlowId(host.id),
          label: host.kind === 'load-balancer' ? 'internet-facing' : 'public endpoint',
          selectable: false,
          data: { kind: 'internet' },
          style: { stroke: '#38bdf8', strokeWidth: 1.75 },
          ...edgeLabelStyle,
        });
      }
    }
    // An ALB or RDS instance has one interface per subnet, but the VPC is one card.
    const addresses = new Map<string, string[]>();
    for (const iface of host.interfaces) {
      addresses.set(iface.networkId, [...(addresses.get(iface.networkId) ?? []), iface.ip]);
    }
    for (const [networkId, ips] of addresses) {
      edges.push({
        id: `attach:${host.id}:${networkId}`,
        source: hostFlowId(host.id),
        target: networkFlowId(networkId),
        label: ips.join(', '),
        selectable: false,
        data: { kind: 'attach' },
        style: { stroke: '#34d399', strokeWidth: 1.75 },
        ...edgeLabelStyle,
      });
    }
    if (host.kind === 'load-balancer') {
      const byTarget = new Map<string, string[]>();
      for (const listener of host.listeners) {
        if (listener.redirectToHttps) continue;
        for (const target of listener.targets) {
          byTarget.set(target.hostId, [
            ...(byTarget.get(target.hostId) ?? []),
            `${String(listener.port)} → :${String(target.port)}`,
          ]);
        }
      }
      for (const [targetId, labels] of byTarget) {
        edges.push({
          id: `lb:${host.id}:${targetId}`,
          source: hostFlowId(host.id),
          target: hostFlowId(targetId),
          label: labels.join(', '),
          selectable: false,
          data: { kind: 'load-balancer' },
          style: { stroke: '#a78bfa', strokeWidth: 1.75 },
          ...edgeLabelStyle,
        });
      }
    }
  }

  for (const zone of graph.dnsZones) {
    const byHost = new Map<string, { labels: string[]; proxied: boolean }>();
    for (const record of zone.records) {
      const host =
        record.type === 'A'
          ? hostByPublicIp(graph, record.value)
          : record.type === 'CNAME'
            ? hostByEndpoint(graph, record.value)
            : null;
      if (!host) continue;
      const entry = byHost.get(host.id) ?? { labels: [], proxied: false };
      entry.labels.push(fqdnOf(zone, record));
      entry.proxied ||= record.proxied;
      byHost.set(host.id, entry);
    }
    for (const [hostId, entry] of byHost) {
      edges.push({
        id: `dns:${zone.id}:${hostId}`,
        source: zoneFlowId(zone.id),
        target: hostFlowId(hostId),
        label: entry.labels.join(', '),
        selectable: false,
        data: { kind: 'dns' },
        style: { stroke: entry.proxied ? '#fb923c' : '#a1a1aa', strokeWidth: 1.75 },
        ...edgeLabelStyle,
      });
    }
  }

  for (const { zone, proxied } of cloudflareEdgeZones(graph)) {
    if (!proxied) continue;
    edges.push({
      id: `cloudflare:${zone.id}`,
      source: zoneFlowId(zone.id),
      target: CLOUDFLARE_ID,
      label: 'proxied',
      selectable: false,
      data: { kind: 'cloudflare' },
      style: { stroke: '#fb923c', strokeWidth: 1.25, strokeDasharray: '2 4' },
      ...edgeLabelStyle,
    });
  }
  for (const node of placedTunnels(graph)) {
    edges.push({
      id: `tunnel:${node.id}`,
      source: serviceFlowId(node.id),
      target: CLOUDFLARE_ID,
      label: 'outbound tunnel',
      selectable: false,
      data: { kind: 'tunnel' },
      style: { stroke: '#fb923c', strokeWidth: 1.75, strokeDasharray: '6 3' },
      ...edgeLabelStyle,
    });
  }

  for (const edge of deriveEdges(graph)) {
    edges.push({
      id: edge.id,
      source: serviceFlowId(edge.sourceId),
      target: serviceFlowId(edge.targetId),
      label: edge.labels.join(', '),
      data: { kind: 'dependency' },
      style: { stroke: '#7c6bd6', strokeWidth: 1, strokeDasharray: '4 4' },
      ...edgeLabelStyle,
    });
  }
  for (const link of policyView(graph).links) {
    const ports =
      link.ports === null
        ? 'all ports'
        : [...link.ports].map((port) => `:${String(port)}`).join(' ');
    edges.push({
      id: link.id,
      source: serviceFlowId(link.source),
      target: serviceFlowId(link.target),
      label: link.fromIngress ? `allow ingress ${ports}` : `allow ${ports}`,
      selectable: false,
      type: 'policy',
      data: { kind: 'policy' },
      style: { stroke: '#34d399', strokeWidth: 1.5 },
    });
  }
  return edges;
}

/** Networks that hold at least one host sit beside those hosts' regions instead of in the layer stack. */
function attachedRegions(graph: InfraGraph): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  for (const host of graph.hosts) {
    for (const iface of host.interfaces) {
      const id = networkFlowId(iface.networkId);
      const regions = result.get(id) ?? new Set<string>();
      regions.add(`region:${host.provider}:${host.region}`);
      result.set(id, regions);
    }
  }
  return result;
}

function toElk(specs: Spec[]): ElkNode {
  const byId = new Map<string, ElkNode>();
  for (const spec of specs) {
    byId.set(spec.id, {
      id: spec.id,
      layoutOptions: spec.layoutOptions,
      ...(spec.leafSize ?? { children: [] }),
    });
  }
  const root: ElkNode = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'DOWN',
      'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
      'elk.spacing.nodeNode': GROUP_GAP,
      'elk.layered.spacing.nodeNodeBetweenLayers': LAYER_GAP,
      'elk.padding': '[top=0,left=0,bottom=0,right=0]',
    },
    children: [],
  };
  for (const spec of specs) {
    const elkNode = byId.get(spec.id);
    const container = spec.parentId === undefined ? root : byId.get(spec.parentId);
    if (!elkNode || !container) continue;
    container.children = [...(container.children ?? []), elkNode];
  }
  return root;
}

function collectBoxes(node: ElkNode, into: Map<string, Box>): void {
  for (const child of node.children ?? []) {
    into.set(child.id, {
      x: child.x ?? 0,
      y: child.y ?? 0,
      width: child.width ?? 0,
      height: child.height ?? 0,
    });
    collectBoxes(child, into);
  }
}

function placeBesideRegions(
  specs: Spec[],
  boxes: Map<string, Box>,
  attached: Map<string, Set<string>>,
): void {
  const obstacles = specs.flatMap((spec) => {
    const box = spec.parentId === undefined && !attached.has(spec.id) ? boxes.get(spec.id) : null;
    return box ? [box] : [];
  });
  for (const spec of specs) {
    const regionIds = attached.get(spec.id);
    if (!regionIds || !spec.leafSize) continue;
    const members = [...regionIds].flatMap((id) => {
      const box = boxes.get(id);
      return box ? [box] : [];
    });
    if (members.length === 0) continue;
    const top = Math.min(...members.map((b) => b.y));
    const bottom = Math.max(...members.map((b) => b.y + b.height));
    const { width, height } = spec.leafSize;
    const y = (top + bottom) / 2 - height / 2;
    let x = Math.max(...members.map((b) => b.x + b.width)) + 60;
    const clash = (): Box | undefined =>
      obstacles.find(
        (box) =>
          x < box.x + box.width + 20 &&
          x + width + 20 > box.x &&
          y < box.y + box.height + 20 &&
          y + height + 20 > box.y,
      );
    for (let box = clash(); box; box = clash()) x = box.x + box.width + 40;
    const placed = { x, y, width, height };
    boxes.set(spec.id, placed);
    obstacles.push(placed);
  }
}

let elk: InstanceType<typeof ELK> | undefined;

/** Positions come only from the automatic layout; nothing about the topology view is persisted. */
export async function layoutTopology(graph: InfraGraph): Promise<TopologyLayout> {
  const specs = buildSpecs(graph);
  const edges = buildEdges(graph);
  const attached = attachedRegions(graph);
  const beside = new Set(specs.filter((s) => attached.has(s.id)).map((s) => s.id));
  const root = toElk(specs.filter((s) => !beside.has(s.id)));
  const present = new Set(specs.filter((s) => !beside.has(s.id)).map((s) => s.id));
  root.edges = edges
    .filter((e) => e.data?.kind !== 'policy' && present.has(e.source) && present.has(e.target))
    .map<ElkExtendedEdge>((e) => ({ id: e.id, sources: [e.source], targets: [e.target] }));

  if (!elk) {
    const { default: Elk } = await import('elkjs/lib/elk.bundled.js');
    elk = new Elk();
  }
  const laidOut = await elk.layout(root);
  const boxes = new Map<string, Box>();
  collectBoxes(laidOut, boxes);
  placeBesideRegions(specs, boxes, attached);

  const nodes = specs.map((spec) =>
    spec.make(boxes.get(spec.id) ?? { x: 0, y: 0, width: 0, height: 0 }),
  );
  return { nodes, edges };
}
