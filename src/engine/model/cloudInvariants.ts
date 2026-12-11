import { cidrContains, cidrsOverlap, parseCidr } from '../net/ipv4';
import { securityGroupHost } from '../net/securityGroup';
import type { Host, LabProject, PrivateNetwork } from './types';

const at = (...parts: (string | number)[]): string => parts.map(String).join('.');

/** An AWS VPC with subnets; a VPC saved before subnets existed has none and keeps loading. */
const hasSubnets = (network: PrivateNetwork): boolean => network.subnets.length > 0;

function findNetworkViolation(network: PrivateNetwork, path: string): string | null {
  const isAwsVpc = network.kind === 'vpc' && network.provider === 'aws';
  if (!isAwsVpc) {
    if (
      network.subnets.length > 0 ||
      network.internetGateway ||
      network.natGatewaySubnetIds.length > 0
    ) {
      return `${path}: subnets, internet gateway and NAT gateways exist only in an AWS VPC`;
    }
    return null;
  }
  const parsedVpc = parseCidr(network.cidr);
  const ids = new Set<string>();
  for (const [index, subnet] of network.subnets.entries()) {
    const subnetPath = at(path, 'subnets', index);
    if (ids.has(subnet.id)) return `${subnetPath}.id: duplicate subnet id "${subnet.id}"`;
    ids.add(subnet.id);
    const parsed = parseCidr(subnet.cidr);
    if (parsed === null || parsedVpc === null) continue;
    if (
      parsed.prefix < parsedVpc.prefix ||
      !cidrContains(network.cidr, subnet.cidr.split('/')[0] ?? '')
    ) {
      return `${subnetPath}.cidr: ${subnet.cidr} is not inside the VPC range ${network.cidr}`;
    }
    for (const other of network.subnets.slice(0, index)) {
      if (cidrsOverlap(subnet.cidr, other.cidr)) {
        return `${subnetPath}.cidr: ${subnet.cidr} overlaps subnet "${other.name}" (${other.cidr})`;
      }
    }
  }
  for (const [index, id] of network.natGatewaySubnetIds.entries()) {
    const subnet = network.subnets.find((candidate) => candidate.id === id);
    const natPath = at(path, 'natGatewaySubnetIds', index);
    if (subnet === undefined) return `${natPath}: no subnet with id "${id}"`;
    if (subnet.route !== 'internet-gateway') {
      return `${natPath}: a NAT gateway must sit in a public subnet, but "${subnet.name}" has no route to the internet gateway`;
    }
  }
  return null;
}

function findInterfaceViolation(
  host: Host,
  path: string,
  networks: ReadonlyMap<string, PrivateNetwork>,
): string | null {
  for (const [index, iface] of host.interfaces.entries()) {
    const network = networks.get(iface.networkId);
    if (network === undefined) continue;
    const ifacePath = at(path, 'interfaces', index);
    if (iface.subnetId === null) {
      if (hasSubnets(network)) {
        return `${ifacePath}.subnetId: an interface in the AWS VPC "${network.name}" must name one of its subnets`;
      }
      continue;
    }
    const subnet = network.subnets.find((candidate) => candidate.id === iface.subnetId);
    if (subnet === undefined) {
      return `${ifacePath}.subnetId: network "${network.name}" has no subnet with id "${iface.subnetId}"`;
    }
    if (!cidrContains(subnet.cidr, iface.ip)) {
      return `${ifacePath}.ip: "${iface.ip}" is not inside subnet "${subnet.name}" (${subnet.cidr})`;
    }
  }
  return null;
}

function findManagedViolation(host: Host, path: string, project: LabProject): string | null {
  const { graph } = project;
  const zones = new Set(
    host.interfaces.flatMap((iface) => {
      const network = graph.networks.find((candidate) => candidate.id === iface.networkId);
      const subnet = network?.subnets.find((candidate) => candidate.id === iface.subnetId);
      return subnet === undefined ? [] : [subnet.availabilityZone];
    }),
  );
  const label = host.kind === 'load-balancer' ? 'An Application Load Balancer' : 'An RDS database';
  const hint =
    host.kind === 'load-balancer'
      ? 'it needs subnets in at least two Availability Zones'
      : 'its DB subnet group needs subnets in at least two Availability Zones';
  if (zones.size < 2) {
    return `${at(path, 'interfaces')}: ${label} has interfaces in ${String(zones.size)} Availability Zone(s); ${hint}`;
  }
  if (host.dockerNetworks.length > 0) {
    return `${at(path, 'dockerNetworks')}: a managed ${host.kind === 'load-balancer' ? 'load balancer' : 'database'} has no Docker networks`;
  }
  if (host.publicIp !== null) {
    return `${at(path, 'publicIp')}: a managed ${host.kind === 'load-balancer' ? 'load balancer' : 'database'} is reached by its DNS endpoint, not by a public IP`;
  }
  if (host.endpoint === null) return `${at(path, 'endpoint')}: a managed host needs a DNS endpoint`;

  const placed = graph.nodes.filter((node) => node.placement?.hostId === host.id);
  if (host.kind === 'load-balancer') {
    return placed.length > 0
      ? `${path}: a load balancer runs no services, but "${placed[0]?.name ?? ''}" is placed on it`
      : null;
  }
  const [only, extra] = placed;
  if (extra !== undefined) {
    return `${path}: an RDS instance holds exactly one database, but ${String(placed.length)} services are placed on it`;
  }
  if (only !== undefined) {
    if (only.kind !== 'database') {
      return `${path}: only a database can run on RDS, but "${only.name}" is ${only.kind === 'app' ? 'an app' : 'a proxy'}`;
    }
    if (
      only.placement !== null &&
      (only.placement.publish.length > 0 || only.placement.dockerNetworkIds.length > 0)
    ) {
      return `${path}: RDS has no Docker and no published ports, so "${only.name}" cannot have either`;
    }
  }
  return null;
}

function findListenerViolation(host: Host, path: string, project: LabProject): string | null {
  const ports = new Set<number>();
  for (const [index, listener] of host.listeners.entries()) {
    const listenerPath = at(path, 'listeners', index);
    if (ports.has(listener.port)) {
      return `${at(listenerPath, 'port')}: ${host.name} already has a listener on port ${String(listener.port)}`;
    }
    ports.add(listener.port);
    if (listener.redirectToHttps && listener.protocol !== 'http') {
      return `${at(listenerPath, 'redirectToHttps')}: only an HTTP listener can redirect to HTTPS`;
    }
    for (const [targetIndex, target] of listener.targets.entries()) {
      const targetHost = project.graph.hosts.find((candidate) => candidate.id === target.hostId);
      if (targetHost === undefined || targetHost.kind !== 'server') {
        return `${at(listenerPath, 'targets', targetIndex, 'hostId')}: no server with id "${target.hostId}" to receive traffic`;
      }
    }
  }
  return null;
}

/** Rules of the AWS and Cloudflare parts of the model that the field schemas cannot express. */
export function findCloudViolation(project: LabProject): string | null {
  const { hosts, networks, dnsZones } = project.graph;
  const networkById = new Map(networks.map((network) => [network.id, network]));

  for (const [index, network] of networks.entries()) {
    const problem = findNetworkViolation(network, at('graph.networks', index));
    if (problem !== null) return problem;
  }

  for (const [index, host] of hosts.entries()) {
    const path = at('graph.hosts', index);
    const managed = host.kind === 'managed-database' || host.kind === 'load-balancer';
    if (managed) {
      if (host.provider !== 'aws') {
        return `${at(path, 'kind')}: ${host.kind} exists only on AWS (RDS and ALB), not on ${host.provider}`;
      }
    } else if (host.kind === 'server' && (host.endpoint !== null || host.listeners.length > 0)) {
      return `${at(path, 'kind')}: only a managed database or load balancer has an endpoint and listeners`;
    }
    if (host.kind !== 'load-balancer' && host.listeners.length > 0) {
      return `${at(path, 'listeners')}: only a load balancer has listeners`;
    }
    for (const [ifaceIndex, iface] of host.interfaces.entries()) {
      const network = networkById.get(iface.networkId);
      if (network !== undefined && iface.subnetId !== null && !hasSubnets(network)) {
        return `${at(path, 'interfaces', ifaceIndex, 'subnetId')}: network "${network.name}" has no subnets`;
      }
    }
    const interfaceProblem = findInterfaceViolation(host, path, networkById);
    if (interfaceProblem !== null) return interfaceProblem;
    if (managed) {
      const problem = findManagedViolation(host, path, project);
      if (problem !== null) return problem;
    }
    if (host.kind === 'load-balancer') {
      const problem = findListenerViolation(host, path, project);
      if (problem !== null) return problem;
    }
    for (const [ruleIndex, rule] of host.cloudFirewall.inbound.entries()) {
      if (securityGroupHost(rule.source) !== null && host.provider !== 'aws') {
        return `${at(path, 'cloudFirewall.inbound', ruleIndex, 'source')}: a security group source (sg:<server>) exists only on AWS`;
      }
    }
    for (const [ruleIndex, rule] of host.hostFirewall.inbound.entries()) {
      if (securityGroupHost(rule.source) !== null) {
        return `${at(path, 'hostFirewall.inbound', ruleIndex, 'source')}: ufw filters by address; a security group source (sg:<server>) works only in the AWS security group`;
      }
    }
  }

  for (const [index, zone] of dnsZones.entries()) {
    const path = at('graph.dnsZones', index, 'cloudflare');
    if (zone.provider === 'cloudflare' && zone.cloudflare === null) {
      return `${path}: a Cloudflare zone needs its Cloudflare settings`;
    }
    if (zone.provider !== 'cloudflare' && zone.cloudflare !== null) {
      return `${path}: only a Cloudflare zone has Cloudflare settings`;
    }
  }
  return null;
}
