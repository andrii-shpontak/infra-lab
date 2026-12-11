import type { DnsProvider, HostProvider } from './model/types';

export interface HostProviderInfo {
  id: HostProvider;
  label: string;
  machineLabel: string;
  regions: readonly { code: string; label: string }[];
  /** `always` can't be turned off (AWS Security Group); `optional` can (Hetzner, DO); `none` doesn't exist (home). */
  cloudFirewall: 'always' | 'optional' | 'none';
  cloudFirewallLabel: string | null;
  /** `null` means the provider has no private network of its own. */
  vpcLabel: string | null;
}

export const HOST_PROVIDERS: Readonly<Record<HostProvider, HostProviderInfo>> = {
  aws: {
    id: 'aws',
    label: 'AWS',
    machineLabel: 'EC2 instance',
    regions: [
      { code: 'eu-central-1', label: 'Frankfurt' },
      { code: 'eu-west-1', label: 'Ireland' },
      { code: 'us-east-1', label: 'N. Virginia' },
    ],
    cloudFirewall: 'always',
    cloudFirewallLabel: 'Security group',
    vpcLabel: 'VPC',
  },
  hetzner: {
    id: 'hetzner',
    label: 'Hetzner',
    machineLabel: 'Cloud server',
    regions: [
      { code: 'fsn1', label: 'Falkenstein' },
      { code: 'nbg1', label: 'Nuremberg' },
      { code: 'hel1', label: 'Helsinki' },
      { code: 'ash', label: 'Ashburn' },
    ],
    cloudFirewall: 'optional',
    cloudFirewallLabel: 'Cloud Firewall',
    vpcLabel: 'Private network',
  },
  digitalocean: {
    id: 'digitalocean',
    label: 'DigitalOcean',
    machineLabel: 'Droplet',
    regions: [
      { code: 'fra1', label: 'Frankfurt' },
      { code: 'ams3', label: 'Amsterdam' },
      { code: 'nyc3', label: 'New York' },
    ],
    cloudFirewall: 'optional',
    cloudFirewallLabel: 'Cloud Firewall',
    vpcLabel: 'VPC',
  },
  home: {
    id: 'home',
    label: 'Home server',
    machineLabel: 'Home server',
    regions: [{ code: 'home', label: 'Home' }],
    cloudFirewall: 'none',
    cloudFirewallLabel: null,
    vpcLabel: null,
  },
};

export const DNS_PROVIDERS: Readonly<
  Record<DnsProvider, { label: string; supportsProxy: boolean }>
> = {
  cloudflare: { label: 'Cloudflare', supportsProxy: true },
  route53: { label: 'Route 53', supportsProxy: false },
  'hetzner-dns': { label: 'Hetzner DNS', supportsProxy: false },
};
