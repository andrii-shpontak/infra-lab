import type { Host } from '../model/types';
import { CLOUDFLARE_IPV4_RANGES } from '../net/cloudflare';
import { AWS_DOCS } from '../net/docs';
import { rangesCover } from '../net/ipv4';
import { securityGroupHost } from '../net/securityGroup';
import { HOST_PROVIDERS } from '../providers';
import { addHop, block, hostAt, symptom, type Origin, type Run } from './run';
import type { TraceOutcome } from './types';

const FIREWALL_DOCS: Record<Host['provider'], string | undefined> = {
  aws: AWS_DOCS.securityGroups,
  hetzner: 'https://docs.hetzner.com/cloud/firewalls/overview/',
  digitalocean: 'https://docs.digitalocean.com/products/networking/firewalls/',
  home: undefined,
};

/**
 * Whether the rules of `firewall` let every range in `ranges` reach `port`. `securityGroup` is
 * the name of the sender's server when it sits in an AWS security group that a rule may name.
 */
export function firewallAllows(
  firewall: Host['cloudFirewall'],
  port: number,
  protocol: 'tcp' | 'udp',
  ranges: readonly string[],
  securityGroup: string | null = null,
): boolean {
  const matching = firewall.inbound.filter(
    (rule) => rule.protocol === protocol && port >= rule.ports.from && port <= rule.ports.to,
  );
  if (
    securityGroup !== null &&
    matching.some((rule) => securityGroupHost(rule.source) === securityGroup)
  ) {
    return true;
  }
  return rangesCover(
    matching.map((rule) => rule.source),
    ranges,
  );
}

/** The provider firewall in front of `host`; returns an outcome only when it drops the packet. */
export function checkCloudFirewall(
  run: Run,
  host: Host,
  arrivalIp: string,
  origin: Origin,
): TraceOutcome | null {
  const { port } = run.target;
  const at = hostAt(host);
  const provider = HOST_PROVIDERS[host.provider];
  if (provider.cloudFirewall === 'none') return null;
  const label = provider.cloudFirewallLabel ?? 'Cloud firewall';
  const docsUrl = FIREWALL_DOCS[host.provider];
  const firewall = host.cloudFirewall;
  if (!firewall.enabled) {
    addHop(
      run,
      'cloud-firewall',
      'pass',
      `No ${label} attached to ${host.name}`,
      'The provider passes every port through to the server.',
      { at, docsUrl },
    );
    return null;
  }
  if (firewallAllows(firewall, port, 'tcp', origin.ranges, origin.securityGroup)) {
    const viaGroup =
      origin.securityGroup !== null &&
      !rangesCover(
        firewall.inbound
          .filter((rule) => port >= rule.ports.from && port <= rule.ports.to)
          .map((rule) => rule.source),
        origin.ranges,
      );
    addHop(
      run,
      'cloud-firewall',
      'pass',
      `${label} on ${host.name} allows ${String(port)}/tcp from ${viaGroup ? `the security group of ${origin.securityGroup ?? ''}` : origin.label}`,
      viaGroup
        ? "A rule names the sender's security group as its source, so any instance in that group gets in through its private address."
        : 'An inbound rule covers the whole source range.',
      { at, docsUrl },
    );
    return null;
  }
  if (
    origin.cloudflare &&
    CLOUDFLARE_IPV4_RANGES.some((range) => firewallAllows(firewall, port, 'tcp', [range]))
  ) {
    addHop(
      run,
      'cloud-firewall',
      'warn',
      `${label} on ${host.name} allows only some Cloudflare ranges`,
      'Requests through edges in the missing ranges get Error 522.',
      { at, docsUrl, fix: 'Allow all ranges from https://www.cloudflare.com/ips/.' },
    );
    return null;
  }
  const group =
    host.provider === 'aws' && origin.securityGroup !== null
      ? ` Or allow the security group of ${origin.securityGroup} as a source (sg:${origin.securityGroup}).`
      : '';
  return block(
    run,
    'cloud-firewall',
    `${label} on ${host.name} blocks ${String(port)}/tcp from ${origin.label}`,
    'Inbound traffic is denied unless a rule allows it, and the packet is dropped silently.',
    {
      at,
      docsUrl,
      fix: `Add an inbound rule: ${String(port)}/tcp from ${origin.cidrText}.${group}`,
      symptom: symptom(run, 'timeout', arrivalIp),
    },
  );
}
