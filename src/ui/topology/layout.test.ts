import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../../engine/counterRandom';
import { PROJECT_TEMPLATES } from '../../content/templates';
import { createDnsZone, createNode } from '../../engine';
import { AwsLab, K8sLab, PRODUCTION_ID, app, database, deploy, proxy } from '../../engine/testing';
import { cloudflareChips, layoutTopology, type TopologyFlowNode } from './layout';

const now = new Date('2026-01-01T00:00:00.000Z');

async function layoutOf(id: 'multi-cloud' | 'node-postgres' | 'blank') {
  const template = PROJECT_TEMPLATES.find((t) => t.id === id);
  if (!template) throw new Error(`Missing template ${id}`);
  const project = template.build(createCounterRandom(), now);
  return { project, layout: await layoutTopology(project.graph) };
}

const byId = (nodes: TopologyFlowNode[], id: string): TopologyFlowNode | undefined =>
  nodes.find((n) => n.id === id);

describe('layoutTopology', () => {
  it('nests services in hosts and hosts in provider and region groups', async () => {
    const { project, layout } = await layoutOf('multi-cloud');
    const { graph } = project;

    for (const service of graph.nodes) {
      const node = byId(layout.nodes, `service:${service.id}`);
      expect(node?.parentId).toBe(`host:${service.placement?.hostId ?? ''}`);
    }
    const regionIds = new Set(layout.nodes.filter((n) => n.type === 'region').map((n) => n.id));
    expect(regionIds).toEqual(new Set(['region:aws:eu-central-1', 'region:hetzner:fsn1']));
    for (const host of graph.hosts) {
      expect(byId(layout.nodes, `host:${host.id}`)?.parentId).toBe(
        `region:${host.provider}:${host.region}`,
      );
    }
    const titles = layout.nodes.flatMap((n) => (n.type === 'region' ? [n.data.title] : []));
    expect(titles).toContain('Hetzner · fsn1 Falkenstein');
  });

  it('sizes groups from the layout and lists parents before children', async () => {
    const { layout } = await layoutOf('multi-cloud');
    const order = new Map(layout.nodes.map((n, index) => [n.id, index]));
    for (const node of layout.nodes) {
      expect(node.width).toBeGreaterThan(0);
      expect(node.height).toBeGreaterThan(0);
      if (node.parentId !== undefined) {
        expect(order.get(node.parentId)).toBeLessThan(order.get(node.id) ?? -1);
      }
    }
    const host = layout.nodes.find((n) => n.type === 'host' && n.data.name === 'app-1');
    const services = layout.nodes.filter((n) => n.parentId === host?.id);
    expect(services).toHaveLength(2);
    expect(host?.height ?? 0).toBeGreaterThan(
      services.reduce((sum, s) => sum + (s.height ?? 0), 0),
    );
  });

  it('draws internet, private network and DNS edges', async () => {
    const { project, layout } = await layoutOf('multi-cloud');
    const app1 = project.graph.hosts.find((h) => h.name === 'app-1');
    const db1 = project.graph.hosts.find((h) => h.name === 'db-1');
    const wg = project.graph.networks.find((n) => n.name === 'wg');
    const zone = project.graph.dnsZones[0];
    if (!app1 || !db1 || !wg || !zone) throw new Error('Template data missing');

    const has = (source: string, target: string): boolean =>
      layout.edges.some((e) => e.source === source && e.target === target);
    expect(has('internet', `host:${app1.id}`)).toBe(true);
    expect(has(`host:${app1.id}`, `network:${wg.id}`)).toBe(true);
    expect(has(`host:${db1.id}`, `network:${wg.id}`)).toBe(true);
    expect(has(`zone:${zone.id}`, `host:${app1.id}`)).toBe(true);
    const dns = layout.edges.filter((e) => e.data?.kind === 'dns');
    expect(dns).toHaveLength(1);
    expect(dns[0]?.label).toBe('example.com, api.example.com');
    expect(dns[0]?.style?.stroke).toBe('#fb923c');
    expect(layout.edges.filter((e) => e.data?.kind === 'dependency')).toHaveLength(2);
  });

  it('puts unplaced services in the Not deployed group', async () => {
    const { project, layout } = await layoutOf('node-postgres');
    expect(byId(layout.nodes, 'undeployed')?.type).toBe('undeployed');
    for (const service of project.graph.nodes) {
      expect(byId(layout.nodes, `service:${service.id}`)?.parentId).toBe('undeployed');
    }
  });

  it('omits the Not deployed group when no service is unplaced', async () => {
    const { project } = await layoutOf('node-postgres');
    const placedOnly = await layoutTopology({ ...project.graph, nodes: [] });
    expect(byId(placedOnly.nodes, 'undeployed')).toBeUndefined();
  });

  it('lays out an empty project as nothing', async () => {
    const { layout } = await layoutOf('blank');
    expect(layout.nodes.map((n) => n.id)).toEqual(['internet']);
  });
});

describe('layoutTopology for AWS and Cloudflare', () => {
  it('draws an ALB and RDS as distinct host cards with endpoints and no ufw badge', async () => {
    const lab = new AwsLab();
    const web = lab.ec2('web', 'private-a', { publicIp: false });
    const alb = lab.alb(web);
    const rds = lab.rds();
    const { nodes, edges } = await layoutTopology(lab.graph);
    const card = (id: string) => nodes.find((n) => n.id === `host:${id}`);
    expect(card(alb.id)).toMatchObject({
      type: 'host',
      data: {
        kind: 'load-balancer',
        endpoint: alb.endpoint,
        subtitle: 'Application Load Balancer',
      },
    });
    expect(card(alb.id)?.data).toMatchObject({ badges: ['SG: 2 rules', ':443 https'] });
    expect(card(rds.id)?.data).toMatchObject({
      kind: 'managed-database',
      badges: ['SG: 1 rule', 'private'],
    });
    const has = (id: string, source: string, target: string) =>
      edges.find((e) => e.id === id && e.source === source && e.target === target);
    expect(has(`lb:${alb.id}:${web.id}`, `host:${alb.id}`, `host:${web.id}`)?.label).toBe(
      '443 → :3000',
    );
    expect(edges.find((e) => e.id === `internet:${alb.id}`)?.label).toBe('internet-facing');
    expect(edges.some((e) => e.id === `internet:${rds.id}`)).toBe(false);
  });

  it('joins the interfaces of a multi-subnet host into one edge to the VPC', async () => {
    const lab = new AwsLab();
    const alb = lab.alb(lab.ec2('web', 'private-a'));
    const { edges } = await layoutTopology(lab.graph);
    const attach = edges.filter((e) => e.id === `attach:${alb.id}:${lab.vpc.id}`);
    expect(attach).toHaveLength(1);
    expect(attach[0]?.label).toMatch(/^10\.0\.\d+\.\d+, 10\.0\.\d+\.\d+$/);
  });

  it('lists the subnets of a VPC with public/private and NAT marks', async () => {
    const lab = new AwsLab();
    lab.vpc.natGatewaySubnetIds.push(lab.subnet('public-a'));
    const { nodes } = await layoutTopology(lab.graph);
    const vpc = nodes.find((n) => n.id === `network:${lab.vpc.id}`);
    if (vpc?.type !== 'network') throw new Error('VPC card expected');
    expect(vpc.data.internetGateway).toBe(true);
    expect(vpc.data.subnets.map((s) => [s.text, s.isPublic, s.nat])).toEqual([
      ['public-a 10.0.1.0/24 1a', true, true],
      ['public-b 10.0.2.0/24 1b', true, false],
      ['private-a 10.0.11.0/24 1a', false, false],
      ['private-b 10.0.12.0/24 1b', false, false],
    ]);
  });

  it('adds a CNAME edge from the zone to the ALB', async () => {
    const lab = new AwsLab();
    const alb = lab.alb(lab.ec2('web', 'private-a'));
    lab.cname(alb);
    const { edges } = await layoutTopology(lab.graph);
    const dns = edges.filter((e) => e.data?.kind === 'dns');
    expect(dns).toHaveLength(1);
    expect(dns[0]).toMatchObject({ target: `host:${alb.id}`, label: 'app.example.com' });
  });

  it('shows the Cloudflare edge with its settings and an outbound tunnel edge', async () => {
    const lab = new AwsLab();
    const web = lab.ec2('web', 'public-a');
    const zone = createDnsZone('cloudflare', lab.graph, lab.random);
    if (zone.cloudflare) {
      zone.cloudflare.sslMode = 'strict';
      zone.cloudflare.wafRules.push({
        id: 'w',
        description: '',
        pathPrefix: '/admin',
        sourceCidr: '',
        action: 'block',
      });
    }
    lab.graph.dnsZones.push(zone);
    const tunnel = createNode(
      { kind: 'proxy', engine: 'cloudflared' },
      lab.graph,
      lab.random,
      PRODUCTION_ID,
    );
    deploy(lab.graph, tunnel, web);
    const { nodes, edges } = await layoutTopology(lab.graph);
    const edge = nodes.find((n) => n.id === 'cloudflare');
    if (edge?.type !== 'cloudflare') throw new Error('Cloudflare edge expected');
    expect(edge.data.zones[0]?.chips).toEqual(['SSL Full (strict)', 'WAF 1']);
    expect(edges.find((e) => e.id === `tunnel:${tunnel.id}`)).toMatchObject({
      source: `service:${tunnel.id}`,
      target: 'cloudflare',
      label: 'outbound tunnel',
    });
  });

  it('has no Cloudflare edge when nothing is proxied and no tunnel exists', async () => {
    const lab = new AwsLab();
    lab.graph.dnsZones.push(createDnsZone('cloudflare', lab.graph, lab.random));
    const { nodes } = await layoutTopology(lab.graph);
    expect(nodes.some((n) => n.id === 'cloudflare')).toBe(false);
  });
});

describe('layoutTopology on a cluster', () => {
  function clusterLab() {
    const lab = new K8sLab({ ingressController: 'ingress-nginx' });
    const api = lab.place(app('api'), 'LoadBalancer');
    api.replicas = 3;
    const web = lab.place(app('web'));
    const postgres = lab.place(database('postgres'));
    const ingress = lab.place(proxy('ing', [{ host: 'app.example.com', target: web }], 'ingress'));
    lab.policy(PRODUCTION_ID, null);
    lab.policy(PRODUCTION_ID, 'postgres', [{ from: ['api'], ports: [5432] }]);
    lab.policy(PRODUCTION_ID, 'web', [{ ingress: true }]);
    return { lab, api, web, postgres, ingress };
  }

  it('renders the node pools as nodes that hold the pods, replicas spread round-robin', async () => {
    const { lab, api } = clusterLab();
    const { nodes } = await layoutTopology(lab.graph);
    const clusterNodes = nodes.filter((n) => n.type === 'k8sNode');
    expect(clusterNodes).toHaveLength(2);
    for (const node of clusterNodes) expect(node.parentId).toBe(`host:${lab.cluster.id}`);
    const pods = clusterNodes.flatMap((n) => n.data.pods);
    expect(pods.filter((pod) => pod.serviceId === api.id)).toHaveLength(3);
    expect(pods).toHaveLength(5);
  });

  it('puts a Service type chip on services and an Ingress chip on the ingress', async () => {
    const { lab, api, web, ingress } = clusterLab();
    const { nodes } = await layoutTopology(lab.graph);
    const chip = (id: string): string | null | undefined => {
      const node = byId(nodes, `service:${id}`);
      return node?.type === 'service' ? node.data.k8sChip : undefined;
    };
    expect(chip(api.id)).toBe('LoadBalancer');
    expect(chip(web.id)).toBe('ClusterIP');
    expect(chip(ingress.id)).toBe('Ingress');
  });

  it('draws allow lines for the policies and marks default-deny targets', async () => {
    const { lab, api, web, postgres, ingress } = clusterLab();
    const { nodes, edges } = await layoutTopology(lab.graph);
    const policy = edges.filter((e) => e.data?.kind === 'policy');
    expect(policy.map((e) => `${e.source}>${e.target}`).sort()).toEqual(
      [
        `service:${api.id}>service:${postgres.id}`,
        `service:${ingress.id}>service:${web.id}`,
      ].sort(),
    );
    expect(policy.find((e) => e.target === `service:${postgres.id}`)?.label).toBe('allow :5432');
    const denied = nodes.flatMap((n) =>
      n.type === 'service' && n.data.denied ? [n.data.name] : [],
    );
    expect(denied.sort()).toEqual(['api', 'postgres', 'web']);
  });
});

describe('cloudflareChips', () => {
  it('lists mode, HTTPS redirect, WAF and cache counts', () => {
    expect(
      cloudflareChips({
        sslMode: 'flexible',
        alwaysUseHttps: true,
        wafRules: [],
        cacheRules: [{ id: 'c', pathPrefix: '/', edgeTtlSec: 60, hitRatioPercent: 50 }],
      }),
    ).toEqual(['SSL Flexible', 'Always HTTPS', 'Cache 1']);
  });
});
