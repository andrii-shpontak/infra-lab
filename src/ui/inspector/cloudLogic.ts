import {
  HOST_PROVIDERS,
  cidrContains,
  formatIpv4,
  hostByEndpoint,
  parseCidr,
  securityGroupHost,
  securityGroupSource,
  uniqueName,
  validateFirewallRule,
  type AlbListener,
  type CloudflareSslMode,
  type FirewallRule,
  type Host,
  type InfraGraph,
  type OriginTls,
  type PrivateNetwork,
  type Subnet,
} from '../../engine';

const TUNNEL_SUFFIX = '.cfargotunnel.com';

/** The tunnel is identified by its cloudflared node: the generator and the trace both use the node id. */
export const tunnelAddress = (nodeId: string): string => `${nodeId}${TUNNEL_SUFFIX}`;

export interface CnameSuggestion {
  label: string;
  value: string;
}

/** Targets a CNAME in a Cloudflare or Route 53 zone usually points at: tunnels and load balancers of this project. */
export function cnameSuggestions(graph: InfraGraph): CnameSuggestion[] {
  const tunnels = graph.nodes.flatMap((node) =>
    node.kind === 'proxy' && node.engine === 'cloudflared'
      ? [{ label: `${node.name} (tunnel)`, value: tunnelAddress(node.id) }]
      : [],
  );
  const balancers = graph.hosts.flatMap((host) =>
    host.kind === 'load-balancer' && host.endpoint !== null
      ? [{ label: `${host.name} (load balancer)`, value: host.endpoint }]
      : [],
  );
  return [...tunnels, ...balancers];
}

/** What a CNAME value means inside this project, or `null` when it is just an outside name. */
export function describeCnameTarget(graph: InfraGraph, value: string): string | null {
  const name = value.toLowerCase().replace(/\.$/, '');
  if (name.endsWith(TUNNEL_SUFFIX)) {
    const id = name.slice(0, -TUNNEL_SUFFIX.length);
    const node = graph.nodes.find((candidate) => candidate.id.toLowerCase() === id);
    return node?.kind === 'proxy' && node.engine === 'cloudflared'
      ? `→ Cloudflare Tunnel ${node.name}`
      : '⚠ no cloudflared in this project has this tunnel id';
  }
  const balancer = hostByEndpoint(graph, name);
  if (balancer?.kind === 'load-balancer') return `→ load balancer ${balancer.name}`;
  if (balancer?.kind === 'managed-database') return `→ RDS endpoint of ${balancer.name}`;
  return null;
}

/** `sg:<name>` sources an AWS rule can use: every other AWS server of the project. */
export function securityGroupSuggestions(graph: InfraGraph, host: Host): string[] {
  return graph.hosts
    .filter((other) => other.id !== host.id && other.provider === 'aws')
    .map((other) => securityGroupSource(other.name));
}

/** `SG alb` for a security group source, the plain source otherwise. */
export function sourceDisplay(source: string): string {
  const group = securityGroupHost(source);
  return group === null ? source : `SG ${group}`;
}

/** Security group sources exist only in the AWS security group, never in ufw or on another provider. */
export function firewallRuleProblem(
  host: Host,
  layer: 'cloudFirewall' | 'hostFirewall',
  rule: FirewallRule,
): string | null {
  if (
    securityGroupHost(rule.source) !== null &&
    (layer !== 'cloudFirewall' || host.provider !== 'aws')
  ) {
    return 'A security group source (sg:<server>) works only in an AWS security group.';
  }
  return validateFirewallRule(rule);
}

export interface SslModeInfo {
  value: CloudflareSslMode;
  label: string;
  explanation: string;
  /** Whether each leg is encrypted: browser to Cloudflare, Cloudflare to origin. */
  browserEncrypted: boolean;
  originEncrypted: boolean;
}

export const SSL_MODES: readonly SslModeInfo[] = [
  {
    value: 'off',
    label: 'Off',
    explanation: 'No encryption at all: visitors and Cloudflare both use plain http.',
    browserEncrypted: false,
    originEncrypted: false,
  },
  {
    value: 'flexible',
    label: 'Flexible',
    explanation:
      'Visitors use https, Cloudflare talks to the origin over http on port 80. A site that redirects to https loops forever.',
    browserEncrypted: true,
    originEncrypted: false,
  },
  {
    value: 'full',
    label: 'Full',
    explanation: 'https to the origin on 443, but any certificate is accepted, even self-signed.',
    browserEncrypted: true,
    originEncrypted: true,
  },
  {
    value: 'strict',
    label: 'Full (strict)',
    explanation:
      'https to the origin with a trusted certificate (public or Cloudflare Origin CA). A bad one is Error 526.',
    browserEncrypted: true,
    originEncrypted: true,
  },
];

export const ORIGIN_TLS_OPTIONS: readonly {
  value: OriginTls;
  label: string;
  explanation: string;
}[] = [
  {
    value: 'auto',
    label: "Auto (Let's Encrypt)",
    explanation:
      'A publicly trusted certificate the proxy obtains itself. Works with every Cloudflare mode, and Caddy then redirects http to https.',
  },
  {
    value: 'internal',
    label: 'Internal (self-signed)',
    explanation:
      'A self-signed certificate. Browsers warn on a direct visit; Cloudflare Full accepts it, Full (strict) rejects it (Error 526).',
  },
  {
    value: 'origin-ca',
    label: 'Cloudflare Origin CA',
    explanation:
      "A certificate only Cloudflare's edge trusts. Right for Full (strict); a direct visit shows a certificate error.",
  },
  {
    value: 'off',
    label: 'Off',
    explanation: 'No TLS on 443: https to this proxy fails (Cloudflare Full gives Error 525).',
  },
];

export const subnetIsPublic = (subnet: Subnet): boolean => subnet.route === 'internet-gateway';

const AWS_REGION = HOST_PROVIDERS.aws.regions[0]?.code ?? 'eu-central-1';

export function vpcRegion(network: PrivateNetwork): string {
  const zone = network.subnets[0]?.availabilityZone;
  return zone === undefined ? AWS_REGION : zone.slice(0, -1);
}

/** a, b and c of the VPC's region, plus any zone a subnet already uses. */
export function zoneOptions(network: PrivateNetwork): string[] {
  const region = vpcRegion(network);
  const zones = ['a', 'b', 'c'].map((letter) => `${region}${letter}`);
  for (const subnet of network.subnets) {
    if (!zones.includes(subnet.availabilityZone)) zones.push(subnet.availabilityZone);
  }
  return zones;
}

/** The next free /24 inside the VPC, named `subnet-N`; `null` when the VPC has no room or is smaller than a /24. */
export function nextSubnet(network: PrivateNetwork, id: string): Subnet | null {
  const vpc = parseCidr(network.cidr);
  if (vpc === null || vpc.prefix > 24) return null;
  const used = network.subnets.map((subnet) => subnet.cidr);
  for (let offset = 0; offset < 2 ** (24 - vpc.prefix); offset += 1) {
    const cidr = `${formatIpv4(vpc.network + offset * 256)}/24`;
    if (!used.some((other) => overlaps(cidr, other))) {
      return {
        id,
        name: uniqueName(
          'subnet',
          network.subnets.map((subnet) => subnet.name),
        ),
        cidr,
        availabilityZone: `${vpcRegion(network)}a`,
        route: 'none',
      };
    }
  }
  return null;
}

function overlaps(a: string, b: string): boolean {
  const left = parseCidr(a);
  const right = parseCidr(b);
  if (left === null || right === null) return false;
  const leftEnd = left.network + 2 ** (32 - left.prefix);
  const rightEnd = right.network + 2 ** (32 - right.prefix);
  return left.network < rightEnd && right.network < leftEnd;
}

const NAME = /^[a-z0-9][a-z0-9-]*$/;

/** Why `change` would make the saved project unloadable or break the VPC, or `null` when it is safe. */
export function subnetEditProblem(
  network: PrivateNetwork,
  hosts: readonly Host[],
  subnetId: string,
  change: Partial<Pick<Subnet, 'name' | 'cidr' | 'route'>>,
): string | null {
  const subnet = network.subnets.find((candidate) => candidate.id === subnetId);
  if (subnet === undefined) return 'Subnet not found.';
  if (change.name !== undefined) {
    if (!NAME.test(change.name)) return 'Use lower-case letters, digits and hyphens.';
    if (network.subnets.some((other) => other.id !== subnetId && other.name === change.name)) {
      return `Another subnet is already named "${change.name}".`;
    }
  }
  if (change.cidr !== undefined) {
    const parsed = parseCidr(change.cidr);
    const vpc = parseCidr(network.cidr);
    if (parsed === null)
      return 'Use an IPv4 CIDR such as 10.0.3.0/24, with the host bits set to zero.';
    if (
      vpc === null ||
      parsed.prefix < vpc.prefix ||
      !cidrContains(network.cidr, formatIpv4(parsed.network))
    ) {
      return `${change.cidr} is not inside the VPC range ${network.cidr}.`;
    }
    const clash = network.subnets.find(
      (other) => other.id !== subnetId && overlaps(other.cidr, change.cidr ?? ''),
    );
    if (clash) return `${change.cidr} overlaps ${clash.name} (${clash.cidr}).`;
    const stranded = hosts.filter((host) =>
      host.interfaces.some(
        (iface) =>
          iface.networkId === network.id &&
          iface.subnetId === subnetId &&
          !cidrContains(change.cidr ?? '', iface.ip),
      ),
    );
    if (stranded.length > 0) {
      return `${stranded.map((host) => host.name).join(', ')} would have an address outside ${change.cidr}. Move it to another subnet first.`;
    }
  }
  if (
    change.route !== undefined &&
    change.route !== 'internet-gateway' &&
    network.natGatewaySubnetIds.includes(subnetId)
  ) {
    return 'A NAT gateway must stay in a public subnet. Remove the NAT gateway from this subnet first.';
  }
  return null;
}

export function removeSubnetProblem(
  network: PrivateNetwork,
  hosts: readonly Host[],
  subnetId: string,
): string | null {
  const users = hosts.filter((host) =>
    host.interfaces.some((iface) => iface.networkId === network.id && iface.subnetId === subnetId),
  );
  if (users.length > 0) {
    return `${users.map((host) => host.name).join(', ')} still ${users.length === 1 ? 'has' : 'have'} an interface in this subnet.`;
  }
  if (network.natGatewaySubnetIds.includes(subnetId)) {
    return 'This subnet holds a NAT gateway. Remove the NAT gateway first.';
  }
  return null;
}

/** An ALB or RDS instance needs subnets in two zones, so the last pair cannot be broken up. */
export function removeInterfaceProblem(
  host: Host,
  network: PrivateNetwork,
  subnetId: string,
): string | null {
  const zonesLeft = new Set(
    host.interfaces.flatMap((iface) => {
      if (iface.networkId !== network.id || iface.subnetId === subnetId) return [];
      const subnet = network.subnets.find((candidate) => candidate.id === iface.subnetId);
      return subnet === undefined ? [] : [subnet.availabilityZone];
    }),
  );
  return zonesLeft.size < 2
    ? `${host.kind === 'load-balancer' ? 'An ALB' : 'An RDS instance'} needs subnets in at least two Availability Zones.`
    : null;
}

/** Listener ports in the order a user usually wants them, skipping the ones already taken. */
export function nextListenerPort(listeners: readonly AlbListener[]): number {
  const taken = new Set(listeners.map((listener) => listener.port));
  for (const port of [443, 80, 8080, 8443]) {
    if (!taken.has(port)) return port;
  }
  let port = 9000;
  while (taken.has(port)) port += 1;
  return port;
}
