const PREFIX = 'sg:';

/** The firewall `source` that names another host's security group. */
export const securityGroupSource = (hostName: string): string => `${PREFIX}${hostName}`;

/** The host name inside an `sg:<host>` source, or `null` for a CIDR. */
export function securityGroupHost(source: string): string | null {
  return source.startsWith(PREFIX) ? source.slice(PREFIX.length) : null;
}
