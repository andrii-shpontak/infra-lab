import { describe, expect, it } from 'vitest';
import {
  createHost,
  createLoadBalancer,
  createManagedDatabase,
} from '../../engine/graph/factories';
import { addHost, attachHost, placeService } from '../../engine/graph/topology';
import type { Host, LabProject, PrivateNetwork } from '../../engine/model/types';
import { awsStyle } from './awsStyle';
import { buildMission, learnerRandom, need, progressOf, service } from './testing';

const vpcOf = (project: LabProject): PrivateNetwork => need(project.graph.networks[0], 'the VPC');

const subnetId = (project: LabProject, name: string): string =>
  need(
    vpcOf(project).subnets.find((subnet) => subnet.name === name),
    name,
  ).id;

function moveApiToPrivateInstance(project: LabProject): Host {
  const random = learnerRandom();
  const host = createHost('aws', project.graph, random);
  host.name = 'app-1';
  host.publicIp = null;
  addHost(project.graph, host);
  const attached = attachHost(
    project.graph,
    host.id,
    vpcOf(project).id,
    subnetId(project, 'private-a'),
  );
  if (!attached.ok) throw new Error(attached.reason);
  const api = service(project, 'api');
  const placed = placeService(project.graph, api.id, host.id);
  if (!placed.ok) throw new Error(placed.reason);
  if (api.placement) {
    api.placement.publish = [
      { hostAddress: '0.0.0.0', hostPort: 3000, containerPort: 3000, protocol: 'tcp' },
    ];
  }
  host.cloudFirewall = {
    enabled: true,
    inbound: [
      {
        id: random.id(),
        ports: { from: 3000, to: 3000 },
        protocol: 'tcp',
        source: 'sg:alb',
        description: 'App',
      },
    ],
  };
  return host;
}

function addAlb(project: LabProject, target: Host): Host {
  const random = learnerRandom();
  const alb = createLoadBalancer(project.graph, random);
  alb.listeners.push({
    id: random.id(),
    port: 443,
    protocol: 'https',
    certificateDomain: 'app.example.com',
    redirectToHttps: false,
    targets: [{ hostId: target.id, port: 3000 }],
    healthCheckPath: '/',
  });
  addHost(project.graph, alb);
  const [zone] = project.graph.dnsZones;
  const record = need(zone?.records[0], 'app record');
  record.type = 'CNAME';
  record.value = need(alb.endpoint ?? undefined, 'ALB endpoint');
  return alb;
}

function moveDatabaseToRds(project: LabProject): void {
  const rds = createManagedDatabase(project.graph, learnerRandom());
  addHost(project.graph, rds);
  const placed = placeService(project.graph, service(project, 'postgres').id, rds.id);
  if (!placed.ok) throw new Error(placed.reason);
}

function addNat(project: LabProject): void {
  const vpc = vpcOf(project);
  vpc.natGatewaySubnetIds = [subnetId(project, 'public-a')];
  for (const subnet of vpc.subnets) {
    if (subnet.name.startsWith('private')) subnet.route = 'nat-gateway';
  }
}

const doneIds = (project: LabProject): string[] =>
  progressOf(awsStyle, project)
    .goals.filter((goal) => goal.done)
    .map((goal) => goal.id);

describe('mission 12: The AWS way', () => {
  it('starts with everything on one public instance', () => {
    const project = buildMission(awsStyle);
    expect(project.graph.networks[0]?.subnets).toHaveLength(4);
    expect(doneIds(project)).toEqual(['site-up']);
    const goals = progressOf(awsStyle, project).goals;
    expect(goals.find((g) => g.id === 'through-alb')?.detail).toBe(
      'The request does not go through a load balancer.',
    );
    expect(goals.find((g) => g.id === 'rds')?.detail).toContain('not on RDS');
  });

  it('is solved by the ALB, a private api, RDS and a NAT gateway', () => {
    const project = buildMission(awsStyle);
    const app1 = moveApiToPrivateInstance(project);
    addAlb(project, app1);
    moveDatabaseToRds(project);
    addNat(project);
    const progress = progressOf(awsStyle, project);
    expect(progress.goals.filter((g) => !g.done)).toEqual([]);
    expect(progress.complete).toBe(true);
  });

  it('is not solved without the NAT gateway: the private api cannot pull images', () => {
    const project = buildMission(awsStyle);
    addAlb(project, moveApiToPrivateInstance(project));
    moveDatabaseToRds(project);
    const progress = progressOf(awsStyle, project);
    expect(progress.goals.find((g) => g.id === 'egress')?.done).toBe(false);
    expect(progress.complete).toBe(false);
  });

  it('is not solved while the api keeps a public address', () => {
    const project = buildMission(awsStyle);
    const web1 = need(
      project.graph.hosts.find((host) => host.name === 'web-1'),
      'web-1',
    );
    addAlb(project, web1);
    moveDatabaseToRds(project);
    addNat(project);
    const progress = progressOf(awsStyle, project);
    expect(progress.goals.find((g) => g.id === 'api-private')?.detail).toContain('has a public IP');
    expect(progress.complete).toBe(false);
  });

  it('does not count an RDS instance that is open to the internet', () => {
    const project = buildMission(awsStyle);
    addAlb(project, moveApiToPrivateInstance(project));
    moveDatabaseToRds(project);
    addNat(project);
    const rds = need(
      project.graph.hosts.find((host) => host.kind === 'managed-database'),
      'rds',
    );
    rds.publiclyAccessible = true;
    for (const subnet of vpcOf(project).subnets) subnet.route = 'internet-gateway';
    const rdsRule = need(rds.cloudFirewall.inbound[0], 'rds rule');
    rdsRule.source = '0.0.0.0/0';
    for (const iface of rds.interfaces) iface.subnetId = subnetId(project, 'public-a');
    expect(progressOf(awsStyle, project).goals.find((g) => g.id === 'rds')?.done).toBe(false);
  });

  it('drops the keep goal when the site goes down', () => {
    const project = buildMission(awsStyle);
    const [zone] = project.graph.dnsZones;
    need(zone?.records[0], 'app record').value = '203.0.113.99';
    expect(doneIds(project)).toEqual([]);
  });
});
