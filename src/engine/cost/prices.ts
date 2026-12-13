export type Currency = 'EUR' | 'USD';

export interface Plan {
  id: string;
  vcpu: number;
  memoryMb: number;
  /** Per month for Hetzner and DigitalOcean; per hour for AWS. */
  price: number;
}

export const PRICES_CHECKED_AT = '2026-12';

/** Fixed on purpose: the panel compares options, it does not track the market. */
export const EUR_TO_USD = 1.08;

export const HOURS_PER_MONTH = 730;

export const PRICING_PAGES = [
  { label: 'Hetzner Cloud', url: 'https://www.hetzner.com/cloud/' },
  { label: 'DigitalOcean', url: 'https://www.digitalocean.com/pricing/droplets' },
  { label: 'AWS EC2', url: 'https://aws.amazon.com/ec2/pricing/on-demand/' },
  { label: 'AWS RDS', url: 'https://aws.amazon.com/rds/postgresql/pricing/' },
  { label: 'AWS ELB', url: 'https://aws.amazon.com/elasticloadbalancing/pricing/' },
  { label: 'AWS VPC (NAT, IPv4)', url: 'https://aws.amazon.com/vpc/pricing/' },
  { label: 'Amazon EKS', url: 'https://aws.amazon.com/eks/pricing/' },
  { label: 'Cloudflare', url: 'https://www.cloudflare.com/plans/' },
] as const;

/** Hetzner CX series, Falkenstein, EUR per month; the primary IPv4 is counted as part of the plan price. */
export const HETZNER_PLANS: readonly Plan[] = [
  { id: 'CX22', vcpu: 2, memoryMb: 4096, price: 4.59 },
  { id: 'CX32', vcpu: 4, memoryMb: 8192, price: 7.59 },
  { id: 'CX42', vcpu: 8, memoryMb: 16384, price: 18.59 },
  { id: 'CX52', vcpu: 16, memoryMb: 32768, price: 36.09 },
];

/** DigitalOcean Basic droplets, USD per month; they include a public IPv4. */
export const DIGITALOCEAN_PLANS: readonly Plan[] = [
  { id: 's-1vcpu-1gb', vcpu: 1, memoryMb: 1024, price: 6 },
  { id: 's-1vcpu-2gb', vcpu: 1, memoryMb: 2048, price: 12 },
  { id: 's-2vcpu-2gb', vcpu: 2, memoryMb: 2048, price: 18 },
  { id: 's-2vcpu-4gb', vcpu: 2, memoryMb: 4096, price: 24 },
  { id: 's-4vcpu-8gb', vcpu: 4, memoryMb: 8192, price: 48 },
  { id: 's-8vcpu-16gb', vcpu: 8, memoryMb: 16384, price: 96 },
];

/** AWS eu-central-1 on-demand, USD per hour. */
export const EC2_PLANS: readonly Plan[] = [
  { id: 't3.micro', vcpu: 2, memoryMb: 1024, price: 0.012 },
  { id: 't3.small', vcpu: 2, memoryMb: 2048, price: 0.024 },
  { id: 't3.medium', vcpu: 2, memoryMb: 4096, price: 0.048 },
  { id: 't3.large', vcpu: 2, memoryMb: 8192, price: 0.096 },
  { id: 't3.xlarge', vcpu: 4, memoryMb: 16384, price: 0.192 },
  { id: 't3.2xlarge', vcpu: 8, memoryMb: 32768, price: 0.384 },
];

export const RDS_PLANS: readonly Plan[] = [
  { id: 'db.t3.micro', vcpu: 2, memoryMb: 1024, price: 0.018 },
  { id: 'db.t3.small', vcpu: 2, memoryMb: 2048, price: 0.036 },
  { id: 'db.t3.medium', vcpu: 2, memoryMb: 4096, price: 0.072 },
];

export const AWS_RATES = {
  ebsGbMonth: 0.0952,
  rdsStorageGbMonth: 0.133,
  albHour: 0.027,
  lcuHour: 0.008,
  natHour: 0.052,
  eksHour: 0.1,
  ipv4Hour: 0.005,
} as const;

/** RDS storage a database gets when its volume size is not set. */
export const DEFAULT_RDS_STORAGE_GB = 20;
