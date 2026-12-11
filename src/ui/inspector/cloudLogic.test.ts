import { describe, expect, it } from 'vitest';
import {
  createLoadBalancer,
  createManagedDatabase,
  createNode,
  createPrivateNetwork,
} from '../../engine';
import { PRODUCTION_ID, first, graphWithHosts } from '../../engine/testing';
import type { FirewallRule, Host, InfraGraph, PrivateNetwork, Random } from '../../engine';
import {
  cnameSuggestions,
  describeCnameTarget,
  firewallRuleProblem,
  nextListenerPort,
  nextSubnet,
  removeInterfaceProblem,
  removeSubnetProblem,
  securityGroupSuggestions,
  sourceDisplay,
  subnetEditProblem,
  tunnelAddress,
  zoneOptions,
} from './cloudLogic';

function awsProject(): {
  graph: InfraGraph;
  vpc: PrivateNetwork;
  alb: Host;
  rds: Host;
  web: Host;
  random: Random;
} {
  const { graph, hosts, random } = graphWithHosts('aws');
  const vpc = createPrivateNetwork('vpc', 'aws', graph, random);
  graph.networks.push(vpc);
  const alb = createLoadBalancer(graph, random);
  graph.hosts.push(alb);
  const rds = createManagedDatabase(graph, random);
  graph.hosts.push(rds);
  return { graph, vpc, alb, rds, web: first(hosts), random };
}

const subnetNamed = (vpc: PrivateNetwork, name: string) => {
  const subnet = vpc.subnets.find((candidate) => candidate.name === name);
  if (!subnet) throw new Error(`no subnet ${name}`);
  return subnet;
};

describe('CNAME suggestions', () => {
  it('offers every cloudflared tunnel address and ALB endpoint', () => {
    const { graph, alb, random } = awsProject();
    const tunnel = createNode(
      { kind: 'proxy', engine: 'cloudflared' },
      graph,
      random,
      PRODUCTION_ID,
    );
    graph.nodes.push(tunnel);
    expect(cnameSuggestions(graph)).toEqual([
      { label: `${tunnel.name} (tunnel)`, value: `${tunnel.id}.cfargotunnel.com` },
      { label: `${alb.name} (load balancer)`, value: alb.endpoint },
    ]);
  });

  it('explains what a CNAME value points at, and warns about an unknown tunnel', () => {
    const { graph, alb, rds, random } = awsProject();
    const tunnel = createNode(
      { kind: 'proxy', engine: 'cloudflared' },
      graph,
      random,
      PRODUCTION_ID,
    );
    graph.nodes.push(tunnel);
    expect(describeCnameTarget(graph, tunnelAddress(tunnel.id))).toContain(tunnel.name);
    expect(describeCnameTarget(graph, 'nope.cfargotunnel.com')).toContain('⚠');
    expect(describeCnameTarget(graph, `${alb.endpoint ?? ''}.`)).toContain(alb.name);
    expect(describeCnameTarget(graph, rds.endpoint ?? '')).toContain('RDS');
    expect(describeCnameTarget(graph, 'target.example.net')).toBeNull();
  });
});

describe('security group sources', () => {
  it('suggests the other AWS servers as sg: sources', () => {
    const { graph, alb, web } = awsProject();
    expect(securityGroupSuggestions(graph, web)).toEqual([
      `sg:${alb.name}`,
      `sg:${graph.hosts.find((h) => h.kind === 'managed-database')?.name ?? ''}`,
    ]);
  });

  it('shows an sg: source as "SG <name>"', () => {
    expect(sourceDisplay('sg:alb')).toBe('SG alb');
    expect(sourceDisplay('10.0.0.0/16')).toBe('10.0.0.0/16');
  });

  it('allows sg: only in the AWS security group', () => {
    const { web } = awsProject();
    const rule: FirewallRule = {
      id: 'r',
      ports: { from: 3000, to: 3000 },
      protocol: 'tcp',
      source: 'sg:alb',
      description: '',
    };
    expect(firewallRuleProblem(web, 'cloudFirewall', rule)).toBeNull();
    expect(firewallRuleProblem(web, 'hostFirewall', rule)).toContain('AWS security group');
    expect(firewallRuleProblem({ ...web, provider: 'hetzner' }, 'cloudFirewall', rule)).toContain(
      'AWS security group',
    );
    expect(firewallRuleProblem(web, 'cloudFirewall', { ...rule, source: 'nope' })).toContain(
      'Source must be',
    );
  });
});

describe('subnet edits', () => {
  it('finds the next free /24 and keeps the VPC subnets disjoint', () => {
    const { vpc } = awsProject();
    const added = nextSubnet(vpc, 'new');
    expect(added).toMatchObject({ cidr: '10.0.0.0/24', name: 'subnet', route: 'none' });
    vpc.subnets.push(...(added ? [added] : []));
    expect(nextSubnet(vpc, 'again')?.cidr).toBe('10.0.3.0/24');
  });

  it('returns null for a VPC smaller than a /24', () => {
    const { vpc } = awsProject();
    vpc.cidr = '10.0.0.0/28';
    expect(nextSubnet(vpc, 'x')).toBeNull();
  });

  it('offers the three zones of the region', () => {
    const { vpc } = awsProject();
    expect(zoneOptions(vpc)).toEqual(['eu-central-1a', 'eu-central-1b', 'eu-central-1c']);
  });

  it('rejects a CIDR outside the VPC, an overlap and a CIDR that strands an interface', () => {
    const { graph, vpc, alb } = awsProject();
    const publicA = subnetNamed(vpc, 'public-a');
    const edit = (cidr: string) => subnetEditProblem(vpc, graph.hosts, publicA.id, { cidr });
    expect(edit('192.168.0.0/24')).toContain('not inside');
    expect(edit('10.0.2.0/24')).toContain('overlaps public-b');
    expect(edit('banana')).toContain('IPv4 CIDR');
    expect(alb.interfaces.some((i) => i.subnetId === publicA.id)).toBe(true);
    expect(edit('10.0.5.0/24')).toContain('outside 10.0.5.0/24');
    expect(edit('10.0.1.0/25')).toBeNull();
  });

  it('keeps a NAT gateway in a public subnet', () => {
    const { graph, vpc } = awsProject();
    const publicA = subnetNamed(vpc, 'public-a');
    vpc.natGatewaySubnetIds.push(publicA.id);
    expect(subnetEditProblem(vpc, graph.hosts, publicA.id, { route: 'none' })).toContain('NAT');
    expect(
      subnetEditProblem(vpc, graph.hosts, publicA.id, { route: 'internet-gateway' }),
    ).toBeNull();
  });

  it('checks subnet names', () => {
    const { graph, vpc } = awsProject();
    const publicA = subnetNamed(vpc, 'public-a');
    expect(subnetEditProblem(vpc, graph.hosts, publicA.id, { name: 'public-b' })).toContain(
      'already named',
    );
    expect(subnetEditProblem(vpc, graph.hosts, publicA.id, { name: 'Bad Name' })).toContain(
      'lower-case',
    );
    expect(subnetEditProblem(vpc, graph.hosts, publicA.id, { name: 'edge' })).toBeNull();
  });

  it('refuses to remove a subnet that is in use or holds a NAT gateway', () => {
    const { graph, vpc } = awsProject();
    const publicA = subnetNamed(vpc, 'public-a');
    expect(removeSubnetProblem(vpc, graph.hosts, publicA.id)).toContain('interface');
    const privateB = subnetNamed(vpc, 'private-b');
    const publicB = subnetNamed(vpc, 'public-b');
    vpc.natGatewaySubnetIds.push(publicB.id);
    for (const host of graph.hosts) {
      host.interfaces = host.interfaces.filter((i) => i.subnetId !== publicB.id);
    }
    expect(removeSubnetProblem(vpc, graph.hosts, publicB.id)).toContain('NAT');
    for (const host of graph.hosts) {
      host.interfaces = host.interfaces.filter((i) => i.subnetId !== privateB.id);
    }
    expect(removeSubnetProblem(vpc, graph.hosts, privateB.id)).toBeNull();
  });

  it('keeps an ALB or RDS instance in two zones', () => {
    const { vpc, alb } = awsProject();
    const [one] = alb.interfaces;
    expect(removeInterfaceProblem(alb, vpc, one?.subnetId ?? '')).toContain(
      'two Availability Zones',
    );
  });
});

describe('nextListenerPort', () => {
  it('prefers 443, then 80, and never repeats a port', () => {
    const listener = (port: number) => ({
      id: String(port),
      port,
      protocol: 'http' as const,
      certificateDomain: null,
      redirectToHttps: false,
      targets: [],
      healthCheckPath: '/',
    });
    expect(nextListenerPort([])).toBe(443);
    expect(nextListenerPort([listener(443)])).toBe(80);
    expect(nextListenerPort([listener(443), listener(80), listener(8080), listener(8443)])).toBe(
      9000,
    );
  });
});
