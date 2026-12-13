import { DATABASE_CPU_REQUEST } from '../graph/kubernetes';
import type { Host, InfraGraph, InfraNode, KubernetesCluster, Resources } from '../model/types';
import {
  AWS_RATES,
  DEFAULT_RDS_STORAGE_GB,
  DIGITALOCEAN_PLANS,
  EC2_PLANS,
  EUR_TO_USD,
  HETZNER_PLANS,
  HOURS_PER_MONTH,
  RDS_PLANS,
  type Currency,
  type Plan,
} from './prices';

export interface CostLine {
  label: string;
  detail: string | null;
  /** Monthly amount in the line's own currency. */
  amount: number;
  currency: Currency;
  usd: number;
}

export interface CostGroup {
  id: string;
  name: string;
  lines: CostLine[];
  notes: string[];
  totalUsd: number;
}

export interface CostEstimate {
  groups: CostGroup[];
  totalUsd: number;
}

export interface CostOption {
  id: 'hetzner-cloudflare' | 'aws' | 'k3s-hetzner';
  title: string;
  /** What the money buys, in one sentence. */
  summary: string;
  lines: CostLine[];
  notes: string[];
  totalUsd: number;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;
const sum = (lines: readonly CostLine[]): number =>
  round2(lines.reduce((total, line) => total + line.usd, 0));

function line(
  label: string,
  amount: number,
  currency: Currency,
  detail: string | null = null,
): CostLine {
  return {
    label,
    detail,
    amount: round2(amount),
    currency,
    usd: round2(currency === 'EUR' ? amount * EUR_TO_USD : amount),
  };
}

const hourly = (label: string, rate: number, count = 1, detail: string | null = null): CostLine =>
  line(label, rate * HOURS_PER_MONTH * count, 'USD', detail);

export interface PlanChoice {
  plan: Plan;
  count: number;
  /** `false` when even the largest plan is too small and the count was raised to compensate. */
  fits: boolean;
}

export function pickPlan(plans: readonly Plan[], need: Resources, minCount = 1): PlanChoice {
  const fitting = plans.find((p) => p.vcpu >= need.cpu && p.memoryMb >= need.memoryMb);
  if (fitting) return { plan: fitting, count: minCount, fits: true };
  const largest = plans[plans.length - 1];
  if (!largest) throw new Error('A price table has no plans.');
  const count = Math.max(
    minCount,
    Math.ceil(need.cpu / largest.vcpu),
    Math.ceil(need.memoryMb / largest.memoryMb),
  );
  return { plan: largest, count, fits: false };
}

type ServerProvider = 'hetzner' | 'digitalocean' | 'aws';

const PLANS: Record<ServerProvider, readonly Plan[]> = {
  hetzner: HETZNER_PLANS,
  digitalocean: DIGITALOCEAN_PLANS,
  aws: EC2_PLANS,
};

function planLine(provider: ServerProvider, choice: PlanChoice, label: string): CostLine {
  const count = choice.count > 1 ? `${String(choice.count)} × ` : '';
  const detail = `${count}${choice.plan.id}`;
  if (provider === 'hetzner') return line(label, choice.plan.price * choice.count, 'EUR', detail);
  if (provider === 'digitalocean')
    return line(label, choice.plan.price * choice.count, 'USD', detail);
  return hourly(label, choice.plan.price, choice.count, detail);
}

const NO_FIT_NOTE = 'No single plan is big enough, so the largest plan is multiplied.';

function nodesOn(graph: InfraGraph, host: Host): InfraNode[] {
  return graph.nodes.filter((node) => node.placement?.hostId === host.id);
}

function volumeGb(nodes: readonly InfraNode[]): number {
  return nodes.reduce(
    (total, node) => (node.kind === 'database' ? total + (node.volume?.sizeGb ?? 0) : total),
    0,
  );
}

function clusterLines(host: Host, provider: ServerProvider | 'home'): CostGroup['lines'] {
  const cluster: KubernetesCluster | null = host.kubernetes;
  if (!cluster) return [];
  const lines: CostLine[] = [];
  const distribution = cluster.distribution;
  if (distribution === 'eks') lines.push(hourly('EKS control plane', AWS_RATES.eksHour));
  else if (distribution === 'doks') lines.push(line('DOKS control plane', 0, 'USD', 'free'));
  else if (distribution === 'k3s')
    lines.push(line('k3s control plane', 0, 'USD', 'runs on the nodes'));
  else
    lines.push(
      line(`${distribution.toUpperCase()} control plane`, 0, 'USD', 'free tier, one zonal cluster'),
    );
  if (provider === 'home') return lines;
  for (const pool of cluster.nodePools) {
    const choice = pickPlan(PLANS[provider], pool.size, pool.count);
    lines.push(planLine(provider, choice, `Node pool ${pool.name}`));
  }
  return lines;
}

function hostGroup(graph: InfraGraph, host: Host): CostGroup {
  const lines: CostLine[] = [];
  const notes: string[] = [];
  const placed = nodesOn(graph, host);
  const gb = volumeGb(placed);

  if (host.provider === 'home') {
    lines.push(line(host.kind === 'kubernetes-cluster' ? 'Home cluster' : 'Home server', 0, 'USD'));
    notes.push('Electricity and hardware are not counted.');
    if (host.kind === 'kubernetes-cluster') lines.push(...clusterLines(host, 'home'));
  } else if (host.kind === 'managed-database') {
    const choice = pickPlan(RDS_PLANS, host.size);
    lines.push(hourly('RDS instance', choice.plan.price, 1, choice.plan.id));
    const storage = gb > 0 ? gb : DEFAULT_RDS_STORAGE_GB;
    lines.push(
      line('RDS storage', storage * AWS_RATES.rdsStorageGbMonth, 'USD', `${String(storage)} GB`),
    );
    if (gb === 0)
      notes.push(`No volume size set, so ${String(DEFAULT_RDS_STORAGE_GB)} GB is assumed.`);
    if (!choice.fits) notes.push('Larger than db.t3.medium: priced as db.t3.medium.');
  } else if (host.kind === 'load-balancer') {
    lines.push(hourly('Application Load Balancer', AWS_RATES.albHour));
    lines.push(hourly('Load balancer capacity units', AWS_RATES.lcuHour, 1, '1 LCU assumed'));
    lines.push(
      hourly(
        'Public IPv4',
        AWS_RATES.ipv4Hour,
        Math.max(2, host.interfaces.length),
        'one per subnet',
      ),
    );
  } else if (host.kind === 'kubernetes-cluster') {
    const provider = host.kubernetes?.distribution === 'k3s' ? 'hetzner' : host.provider;
    lines.push(...clusterLines(host, provider));
    if (host.kubernetes?.distribution === 'gke' || host.kubernetes?.distribution === 'aks') {
      notes.push('Nodes are priced as t3 instances; real GKE or AKS machine types differ.');
    }
    if (provider === 'aws' && host.publicIp !== null) {
      lines.push(hourly('Public IPv4', AWS_RATES.ipv4Hour));
    }
    if (gb > 0 && provider === 'aws') {
      lines.push(line('EBS volumes', gb * AWS_RATES.ebsGbMonth, 'USD', `${String(gb)} GB gp3`));
    }
    if (host.kubernetes && host.kubernetes.nodePools.length === 0) notes.push('No node pools yet.');
  } else {
    const provider = host.provider;
    const choice = pickPlan(PLANS[provider], host.size);
    lines.push(planLine(provider, choice, 'Server'));
    if (!choice.fits) notes.push(NO_FIT_NOTE);
    if (provider === 'aws') {
      if (host.publicIp !== null) lines.push(hourly('Public IPv4', AWS_RATES.ipv4Hour));
      if (gb > 0) {
        lines.push(line('EBS volumes', gb * AWS_RATES.ebsGbMonth, 'USD', `${String(gb)} GB gp3`));
      }
    } else {
      notes.push('The plan price includes the public IPv4 and the local disk.');
    }
  }
  return { id: host.id, name: host.name, lines, notes, totalUsd: sum(lines) };
}

export function estimateCost(graph: InfraGraph): CostEstimate {
  const groups: CostGroup[] = graph.hosts.map((host) => hostGroup(graph, host));

  for (const network of graph.networks) {
    const nats = network.natGatewaySubnetIds.length;
    if (nats === 0) continue;
    const lines = [
      hourly(
        'NAT gateway',
        AWS_RATES.natHour,
        nats,
        `${String(nats)} gateway${nats === 1 ? '' : 's'}`,
      ),
      hourly('Public IPv4 for NAT', AWS_RATES.ipv4Hour, nats),
    ];
    groups.push({
      id: network.id,
      name: `Network ${network.name}`,
      lines,
      notes: ['NAT data processing ($0.052 per GB) is not counted.'],
      totalUsd: sum(lines),
    });
  }

  const cloudflare = graph.dnsZones.filter((zone) => zone.provider === 'cloudflare');
  if (cloudflare.length > 0) {
    const lines = cloudflare.map((zone) => line(zone.domain, 0, 'USD', 'Free plan'));
    groups.push({ id: 'cloudflare', name: 'Cloudflare', lines, notes: [], totalUsd: 0 });
  }

  return { groups, totalUsd: round2(groups.reduce((total, group) => total + group.totalUsd, 0)) };
}

const PROXY_RESOURCES: Resources = { cpu: 0.1, memoryMb: 128 };
const DATABASE_MEMORY_MB = 512;
const K3S_NODES = 3;
const K3S_OVERHEAD: Resources = { cpu: 0.25, memoryMb: 512 };

function workloadOf(graph: InfraGraph): { apps: Resources; managedDbs: number[]; selfDbs: number } {
  let cpu = 0;
  let memoryMb = 0;
  const managedDbs: number[] = [];
  let selfDbs = 0;
  for (const node of graph.nodes) {
    if (node.kind === 'app') {
      cpu += node.resources.cpu * node.replicas;
      memoryMb += node.resources.memoryMb * node.replicas;
    } else if (node.kind === 'proxy') {
      cpu += PROXY_RESOURCES.cpu;
      memoryMb += PROXY_RESOURCES.memoryMb;
    } else if (node.engine === 'postgres' || node.engine === 'mysql') {
      managedDbs.push(node.volume?.sizeGb ?? DEFAULT_RDS_STORAGE_GB);
    } else {
      selfDbs += 1;
    }
  }
  return { apps: { cpu, memoryMb }, managedDbs, selfDbs };
}

function withDatabases(base: Resources, count: number): Resources {
  return {
    cpu: base.cpu + count * DATABASE_CPU_REQUEST,
    memoryMb: base.memoryMb + count * DATABASE_MEMORY_MB,
  };
}

function option(
  id: CostOption['id'],
  title: string,
  summary: string,
  lines: CostLine[],
  notes: string[],
): CostOption {
  return { id, title, summary, lines, notes, totalUsd: sum(lines) };
}

export function compareAlternatives(graph: InfraGraph): CostOption[] {
  const { apps, managedDbs, selfDbs } = workloadOf(graph);
  const dbCount = managedDbs.length + selfDbs;
  const sizing = `Workload: ${String(round2(apps.cpu))} vCPU and ${String(apps.memoryMb)} MB for services, ${String(dbCount)} database${dbCount === 1 ? '' : 's'}.`;

  const hetznerChoice = pickPlan(HETZNER_PLANS, withDatabases(apps, dbCount));
  const hetznerNotes = [sizing, 'Databases run in containers on the same servers.'];
  if (!hetznerChoice.fits) hetznerNotes.push(NO_FIT_NOTE);
  const hetzner = option(
    'hetzner-cloudflare',
    'Hetzner + Cloudflare Free',
    'The cheapest way to run everything on Docker Compose with free DNS, TLS and DDoS protection; backups, patching and failover are yours.',
    [planLine('hetzner', hetznerChoice, 'Servers'), line('Cloudflare Free', 0, 'USD')],
    hetznerNotes,
  );

  const ec2Choice = pickPlan(EC2_PLANS, withDatabases(apps, selfDbs));
  const rdsPlan = RDS_PLANS[0];
  if (!rdsPlan) throw new Error('A price table has no plans.');
  const awsLines = [
    planLine('aws', ec2Choice, 'EC2 instances'),
    hourly('Public IPv4 for EC2', AWS_RATES.ipv4Hour, ec2Choice.count),
    hourly('Application Load Balancer', AWS_RATES.albHour),
    hourly('Load balancer capacity units', AWS_RATES.lcuHour, 1, '1 LCU assumed'),
    hourly('Public IPv4 for ALB', AWS_RATES.ipv4Hour, 2, 'one per subnet'),
    hourly('NAT gateway', AWS_RATES.natHour, 1, 'for instances in private subnets'),
    hourly('Public IPv4 for NAT', AWS_RATES.ipv4Hour),
  ];
  if (managedDbs.length > 0) {
    awsLines.push(
      hourly(
        'RDS instances',
        rdsPlan.price,
        managedDbs.length,
        `${String(managedDbs.length)} × ${rdsPlan.id}`,
      ),
    );
    const storage = managedDbs.reduce((total, gb) => total + gb, 0);
    awsLines.push(
      line('RDS storage', storage * AWS_RATES.rdsStorageGbMonth, 'USD', `${String(storage)} GB`),
    );
  }
  const awsNotes = [
    sizing,
    'Multi-AZ, data transfer and NAT data processing are not counted.',
    selfDbs > 0 ? 'Redis and MongoDB run on the EC2 instances: RDS does not host them.' : '',
  ].filter((note) => note !== '');
  if (!ec2Choice.fits) awsNotes.push(NO_FIT_NOTE);
  const aws = option(
    'aws',
    'AWS: EC2 + RDS + ALB',
    'Managed databases with automated backups and a load balancer with health checks across zones, for several times the price of a plain VM.',
    awsLines,
    awsNotes,
  );

  const total = withDatabases(apps, dbCount);
  const perNode: Resources = {
    cpu: total.cpu / (K3S_NODES - 1) + K3S_OVERHEAD.cpu,
    memoryMb: total.memoryMb / (K3S_NODES - 1) + K3S_OVERHEAD.memoryMb,
  };
  const k3sChoice = pickPlan(HETZNER_PLANS, perNode, K3S_NODES);
  const k3sNotes = [
    sizing,
    'Each node is sized so the other two can carry the whole workload if one dies.',
  ];
  if (!k3sChoice.fits) k3sNotes.push(NO_FIT_NOTE);
  const k3s = option(
    'k3s-hetzner',
    'k3s on 3 Hetzner servers',
    'Automatic rescheduling when a node dies and rolling deploys, at a few times the single-server price; databases still run in the cluster and you operate it.',
    [planLine('hetzner', k3sChoice, 'k3s nodes'), line('Cloudflare Free', 0, 'USD')],
    k3sNotes,
  );

  return [hetzner, aws, k3s];
}
