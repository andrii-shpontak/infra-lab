import type { FirewallRule } from '../model/types';

/** https://www.cloudflare.com/ips/ */
export const CLOUDFLARE_IPV4_RANGES: readonly string[] = [
  '173.245.48.0/20',
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '141.101.64.0/18',
  '108.162.192.0/18',
  '190.93.240.0/20',
  '188.114.96.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '162.158.0.0/15',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '131.0.72.0/22',
];

/** https://developers.cloudflare.com/fundamentals/reference/network-ports/ */
export const CLOUDFLARE_HTTP_PORTS: readonly number[] = [80, 8080, 8880, 2052, 2082, 2086, 2095];
export const CLOUDFLARE_HTTPS_PORTS: readonly number[] = [443, 2053, 2083, 2087, 2096, 8443];

/** One inbound tcp rule per Cloudflare IPv4 range for `port`, leaving out rules `existing` already has. */
export function cloudflareFirewallRules(
  existing: readonly FirewallRule[],
  port: number,
  newId: () => string,
): FirewallRule[] {
  return CLOUDFLARE_IPV4_RANGES.filter(
    (range) =>
      !existing.some(
        (rule) =>
          rule.protocol === 'tcp' &&
          rule.ports.from === port &&
          rule.ports.to === port &&
          rule.source === range,
      ),
  ).map((range) => ({
    id: newId(),
    ports: { from: port, to: port },
    protocol: 'tcp',
    source: range,
    description: 'Cloudflare',
  }));
}
