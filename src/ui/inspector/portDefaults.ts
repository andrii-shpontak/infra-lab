import type { FirewallRule, PortPublish, TransportProtocol } from '../../engine';

export const QUICK_RULES = [
  { label: 'SSH 22', port: 22, description: 'SSH' },
  { label: 'HTTP 80', port: 80, description: 'HTTP' },
  { label: 'HTTPS 443', port: 443, description: 'HTTPS' },
];

const FALLBACK_RULE_PORT = 8080;

/**
 * A fresh row must not repeat an existing publication: two equal rows are a port conflict
 * the moment they are added. `onHost` holds every publication on the server, `own` this service's.
 */
export function defaultPublish(
  listenPorts: readonly number[],
  own: readonly PortPublish[],
  onHost: readonly PortPublish[],
): PortPublish {
  const hostAddress = '0.0.0.0';
  const usedHostPort = (port: number): boolean =>
    onHost.some((p) => p.hostAddress === hostAddress && p.hostPort === port);
  const free = listenPorts.find(
    (port) =>
      !usedHostPort(port) &&
      !own.some((p) => p.hostAddress === hostAddress && p.containerPort === port),
  );
  if (free !== undefined) {
    return { hostAddress, hostPort: free, containerPort: free, protocol: 'tcp' };
  }
  const containerPort = listenPorts[0] ?? 80;
  let hostPort = containerPort;
  while (usedHostPort(hostPort) && hostPort < 65535) hostPort += 1;
  return { hostAddress, hostPort, containerPort, protocol: 'tcp' };
}

/** The first port published on the server that no rule of the layer allows yet. */
export function defaultCustomRulePort(
  published: readonly Pick<PortPublish, 'hostPort' | 'protocol'>[],
  rules: readonly Pick<FirewallRule, 'ports' | 'protocol'>[],
): { port: number; protocol: TransportProtocol } {
  const open = published.find(
    (p) =>
      !rules.some(
        (r) => r.protocol === p.protocol && r.ports.from <= p.hostPort && p.hostPort <= r.ports.to,
      ),
  );
  return open
    ? { port: open.hostPort, protocol: open.protocol }
    : { port: FALLBACK_RULE_PORT, protocol: 'tcp' };
}

/** A preset name on a rule that no longer targets its port would mislabel the rule. */
export function descriptionAfterPortsEdit(
  description: string,
  ports: { from: number; to: number },
): string {
  const preset = QUICK_RULES.find((quick) => quick.description === description);
  if (!preset) return description;
  return ports.from === preset.port && ports.to === preset.port ? description : '';
}
