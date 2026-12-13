import { connect } from '../graph/operations';
import type { Host, InfraGraph, LabProject } from '../model/types';
import {
  allowIn,
  app,
  database,
  deploy,
  first,
  graphWithHosts,
  K8sLab,
  proxy,
  PRODUCTION_ID,
  pub,
  variable,
} from '../testing';
import type { TerminalContext } from './types';

const stamp = '2026-01-01T00:00:00.000Z';

const wrap = (graph: InfraGraph, name: string): LabProject => ({
  schemaVersion: 7,
  id: `project-${name}`,
  name,
  createdAt: stamp,
  updatedAt: stamp,
  graph,
  layout: {},
});

/** One Hetzner server running Caddy, api and postgres, firewalls open for the web, and a few DNS shapes. */
export function webLab(): { project: LabProject; host: Host } {
  const { graph, hosts, random } = graphWithHosts('hetzner');
  const host = first(hosts);
  const api = app('api', [variable('JWT_SECRET', 'secret-value', true)]);
  const edge = proxy('edge', [{ host: 'app.example.com', target: api, port: 3000 }], 'caddy');
  const postgres = database('postgres');
  deploy(graph, edge, host, [pub(80), pub(443)]);
  deploy(graph, api, host);
  deploy(graph, postgres, host);
  const wired = connect(graph, api.id, postgres.id, random);
  if (!wired.ok) throw new Error(wired.reason);
  host.cloudFirewall = { enabled: true, inbound: [] };
  for (const port of [22, 80, 443]) allowIn(host, port);
  host.hostFirewall = {
    enabled: true,
    inbound: [
      {
        id: 'ufw-ssh',
        ports: { from: 22, to: 22 },
        protocol: 'tcp',
        source: '203.0.113.9/32',
        description: 'SSH',
      },
      {
        id: 'ufw-web',
        ports: { from: 80, to: 80 },
        protocol: 'tcp',
        source: '0.0.0.0/0',
        description: 'HTTP',
      },
    ],
  };
  const ip = host.publicIp ?? '';
  const record = (name: string, type: 'A' | 'CNAME', value: string, proxied = false) => ({
    id: `r-${name}`,
    name,
    type,
    value,
    ttl: 300,
    proxied,
  });
  graph.dnsZones.push(
    {
      id: 'zone-plain',
      domain: 'example.com',
      provider: 'hetzner-dns',
      cloudflare: null,
      records: [
        record('app', 'A', ip),
        record('www', 'CNAME', 'app.example.com'),
        record('old', 'CNAME', 'www.example.com'),
      ],
    },
    {
      id: 'zone-cf',
      domain: 'shop.dev',
      provider: 'cloudflare',
      cloudflare: {
        sslMode: 'full',
        alwaysUseHttps: true,
        wafRules: [],
        cacheRules: [],
      },
      records: [record('@', 'A', ip, true)],
    },
  );
  return { project: wrap(graph, 'web'), host };
}

export function kubernetesLab(): { project: LabProject; host: Host } {
  const lab = new K8sLab({ ingressController: 'ingress-nginx', metricsServer: true });
  const api = app('api');
  api.replicas = 2;
  const postgres = database('postgres');
  postgres.volume = { sizeGb: 10 };
  const edge = proxy('edge', [{ host: 'api.example.com', target: api }], 'ingress');
  lab.place(api);
  lab.place(postgres, 'ClusterIP');
  lab.place(edge);
  const wired = connect(lab.graph, api.id, postgres.id, lab.random);
  if (!wired.ok) throw new Error(wired.reason);
  lab.policy(PRODUCTION_ID, null);
  lab.policy(PRODUCTION_ID, 'postgres', [{ from: ['api'], ports: [5432] }]);
  lab.policy(PRODUCTION_ID, 'api', [{ ingress: true, ports: [3000] }]);
  return { project: wrap(lab.graph, 'k8s'), host: lab.cluster };
}

export const laptop = (project: LabProject): TerminalContext => ({
  project,
  vantage: { kind: 'laptop' },
  laptopIp: '192.0.2.10',
  environmentId: PRODUCTION_ID,
});

export const onHost = (project: LabProject, host: Host): TerminalContext => ({
  project,
  vantage: { kind: 'host', hostId: host.id },
  laptopIp: '192.0.2.10',
  environmentId: PRODUCTION_ID,
});
