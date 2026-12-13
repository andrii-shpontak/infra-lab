import { describe, expect, it } from 'vitest';
import { createHost } from '../graph/factories';
import { kubernetesAddresses } from '../graph/kubernetes';
import { attachHost } from '../graph/topology';
import {
  allowIn,
  app,
  AwsLab,
  database,
  deploy,
  fromInternet,
  fromService,
  inEnvironment,
  K8sLab,
  proxy,
  pub,
  STAGING_ID,
} from '../testing';
import { acmeProblem } from './acme';
import { trace } from './trace';
import type { TraceResult } from './types';

const layers = (result: TraceResult): string[] => result.hops.map((hop) => hop.layer);
const hop = (result: TraceResult, layer: string) => result.hops.find((h) => h.layer === layer);

function need<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`${what} expected`);
  return value;
}

describe('LoadBalancer and NodePort Services', () => {
  it('reaches a LoadBalancer service on its own IP through Service, policy and pod', () => {
    const lab = new K8sLab();
    const api = lab.place(app('api'), 'LoadBalancer');
    api.healthcheck = { path: '/health', intervalSec: 10 };
    const ip = need(kubernetesAddresses(lab.graph).loadBalancers.get(api.id), 'load balancer IP');
    const result = trace(lab.graph, fromInternet(`http://${ip}:3000`));
    expect(result.outcome).toEqual({ kind: 'reached', target: { type: 'service', id: api.id } });
    expect(layers(result)).toEqual([
      'client',
      'routing',
      'cloud-firewall',
      'k8s-service',
      'k8s-service',
      'network-policy',
      'container',
    ]);
  });

  it('gives a LoadBalancer service a stable IP outside the hosts public IPs', () => {
    const lab = new K8sLab();
    const api = lab.place(app('api'), 'LoadBalancer');
    const first = kubernetesAddresses(lab.graph).loadBalancers.get(api.id);
    lab.place(app('worker', [], 'worker'), 'LoadBalancer');
    expect(kubernetesAddresses(lab.graph).loadBalancers.get(api.id)).toBe(first);
    expect(first).not.toBe(lab.cluster.publicIp);
  });

  it('drops a port the LoadBalancer does not declare', () => {
    const lab = new K8sLab();
    const api = lab.place(app('api'), 'LoadBalancer');
    const ip = need(kubernetesAddresses(lab.graph).loadBalancers.get(api.id), 'ip');
    const result = trace(lab.graph, fromInternet(`http://${ip}:8080`));
    expect(result.outcome).toMatchObject({ kind: 'blocked' });
    expect(result.hops.at(-1)).toMatchObject({ layer: 'k8s-service', status: 'fail' });
  });

  it('applies the cloud firewall in front of a LoadBalancer service', () => {
    const lab = new K8sLab();
    const api = lab.place(app('api'), 'LoadBalancer');
    lab.cluster.cloudFirewall.enabled = true;
    const ip = need(kubernetesAddresses(lab.graph).loadBalancers.get(api.id), 'ip');
    const blocked = trace(lab.graph, fromInternet(`http://${ip}:3000`));
    expect(blocked.hops.at(-1)).toMatchObject({ layer: 'cloud-firewall', status: 'fail' });
    allowIn(lab.cluster, 3000);
    expect(trace(lab.graph, fromInternet(`http://${ip}:3000`)).outcome.kind).toBe('reached');
  });

  it('a ClusterIP service is not reachable from outside, by its virtual IP either', () => {
    const lab = new K8sLab();
    const api = lab.place(app('api'));
    const clusterIp = need(kubernetesAddresses(lab.graph).clusterIps.get(api.id), 'cluster IP');
    const result = trace(lab.graph, fromInternet(`http://${clusterIp}:3000`));
    expect(result.outcome).toMatchObject({ kind: 'blocked' });
    expect(result.hops.at(-1)).toMatchObject({ layer: 'k8s-service', status: 'fail' });
    expect(result.hops.at(-1)?.detail).toContain('exists only inside the cluster');
  });

  it('a pod reaches a ClusterIP like the Service name', () => {
    const lab = new K8sLab();
    const web = lab.place(app('web'));
    const api = lab.place(app('api'));
    const clusterIp = need(kubernetesAddresses(lab.graph).clusterIps.get(api.id), 'cluster IP');
    const result = trace(lab.graph, fromService(web, `http://${clusterIp}:3000`));
    expect(result.outcome).toMatchObject({ kind: 'reached' });
  });

  it('reaches a NodePort service on a node IP and refuses an unused node port', () => {
    const lab = new K8sLab();
    const api = lab.place(app('api'), 'NodePort', 30080);
    const nodes = need(kubernetesAddresses(lab.graph).nodes.get(lab.cluster.id), 'nodes');
    const nodeIp = need(nodes[1]?.publicIp, 'node public IP');
    const ok = trace(lab.graph, fromInternet(`http://${nodeIp}:30080`));
    expect(ok.outcome).toMatchObject({ kind: 'reached' });
    expect(hop(ok, 'k8s-service')?.detail).toContain('even one that runs no pod');
    const wrong = trace(lab.graph, fromInternet(`http://${nodeIp}:30081`));
    expect(wrong.outcome).toMatchObject({ kind: 'blocked' });
    expect(api.placement?.kubernetes?.nodePort).toBe(30080);
  });

  it('picks a node port in 30000-32767 when none is set', () => {
    const lab = new K8sLab();
    const api = lab.place(app('api'), 'NodePort');
    const port = need(kubernetesAddresses(lab.graph).nodePorts.get(api.id), 'node port');
    expect(port).toBeGreaterThanOrEqual(30000);
    expect(port).toBeLessThanOrEqual(32767);
  });

  it('needs the node firewall to allow the node port', () => {
    const lab = new K8sLab();
    lab.place(app('api'), 'NodePort', 30080);
    lab.cluster.cloudFirewall.enabled = true;
    const nodes = need(kubernetesAddresses(lab.graph).nodes.get(lab.cluster.id), 'nodes');
    const target = `http://${need(nodes[0]?.publicIp, 'ip')}:30080`;
    expect(trace(lab.graph, fromInternet(target)).hops.at(-1)).toMatchObject({
      layer: 'cloud-firewall',
      status: 'fail',
    });
    allowIn(lab.cluster, 30080);
    expect(trace(lab.graph, fromInternet(target)).outcome.kind).toBe('reached');
  });
});

describe('Ingress TLS through cert-manager', () => {
  const URL = 'https://app.example.com';

  function lab(controller: 'ingress-nginx' | 'traefik', certManager: boolean) {
    const k8s = new K8sLab({ ingressController: controller, certManager });
    const api = k8s.place(app('api'));
    const ingress = k8s.place(
      proxy('web-ingress', [{ host: 'app.example.com', target: api }], 'ingress'),
    );
    ingress.tls = 'auto';
    return { k8s, api, ingress };
  }

  it.each([
    ['ingress-nginx', 'Kubernetes Ingress Controller Fake Certificate'],
    ['traefik', 'TRAEFIK DEFAULT CERT'],
  ] as const)('serves the %s fake certificate when cert-manager is missing', (controller, cert) => {
    const { k8s } = lab(controller, false);
    k8s.dns('app', need(k8s.cluster.publicIp, 'ip'));
    const result = trace(k8s.graph, fromInternet(URL));
    expect(result.outcome).toMatchObject({
      kind: 'blocked',
      symptom: `curl: (60) SSL certificate problem: self-signed certificate (${cert})`,
    });
    expect(result.hops.at(-1)).toMatchObject({ layer: 'ingress', status: 'fail' });
    expect(result.hops.at(-1)?.fix).toContain('ClusterIssuer');
    expect(result.hops.at(-1)?.docsUrl).toBe('https://cert-manager.io/docs/installation/');
  });

  it('issues the certificate over the public path when cert-manager is installed', () => {
    const { k8s, api } = lab('ingress-nginx', true);
    k8s.dns('app', need(k8s.cluster.publicIp, 'ip'));
    const result = trace(k8s.graph, fromInternet(URL));
    expect(result.outcome).toEqual({ kind: 'reached', target: { type: 'service', id: api.id } });
  });

  it('answers the validation probe at the Ingress itself', () => {
    const { k8s, ingress } = lab('traefik', true);
    k8s.dns('app', need(k8s.cluster.publicIp, 'ip'));
    const result = trace(k8s.graph, {
      source: { kind: 'internet' },
      target: 'http://app.example.com/.well-known/acme-challenge/probe',
      purpose: 'acme',
    });
    expect(result.outcome).toEqual({
      kind: 'reached',
      target: { type: 'service', id: ingress.id },
    });
  });

  it('reports the cert-manager self-check error for each way the challenge can fail', () => {
    const url = 'http://app.example.com/.well-known/acme-challenge/probe';
    const selfCheck = (cause: string): string =>
      `Waiting for HTTP-01 challenge propagation: failed to perform self check GET request '${url}': Get "${url}": ${cause}`;

    const noDns = lab('ingress-nginx', true);
    expect(acmeProblem(noDns.k8s.graph, noDns.ingress, 'app.example.com')?.error).toBe(
      selfCheck('dial tcp: lookup app.example.com on 10.43.0.10:53: no such host'),
    );

    const lost = lab('ingress-nginx', true);
    lost.k8s.dns('app', '198.51.100.77');
    expect(acmeProblem(lost.k8s.graph, lost.ingress, 'app.example.com')?.error).toBe(
      selfCheck('dial tcp 198.51.100.77:80: i/o timeout'),
    );

    const refused = lab('traefik', true);
    const empty = createHost('hetzner', refused.k8s.graph, refused.k8s.random);
    refused.k8s.graph.hosts.push(empty);
    refused.k8s.dns('app', need(empty.publicIp, 'ip'));
    expect(acmeProblem(refused.k8s.graph, refused.ingress, 'app.example.com')?.error).toBe(
      selfCheck(`dial tcp ${need(empty.publicIp, 'ip')}:80: connect: connection refused`),
    );

    const stranger = lab('ingress-nginx', true);
    const other = createHost('hetzner', stranger.k8s.graph, stranger.k8s.random);
    stranger.k8s.graph.hosts.push(other);
    const web = app('stranger');
    web.listen = [{ address: '0.0.0.0', port: 80, protocol: 'http' }];
    deploy(stranger.k8s.graph, web, other, [pub(80)]);
    stranger.k8s.dns('app', need(other.publicIp, 'ip'));
    expect(acmeProblem(stranger.k8s.graph, stranger.ingress, 'app.example.com')?.error).toBe(
      "Waiting for HTTP-01 challenge propagation: wrong status code '404', expected '200'",
    );
  });

  it('blocks https with the controller default certificate while validation fails', () => {
    const { k8s } = lab('traefik', true);
    k8s.dns('app', need(k8s.cluster.publicIp, 'ip'));
    k8s.cluster.cloudFirewall.enabled = true;
    allowIn(k8s.cluster, 443);
    const result = trace(k8s.graph, fromInternet(URL));
    expect(result.outcome).toMatchObject({
      kind: 'blocked',
      symptom: expect.stringContaining('TRAEFIK DEFAULT CERT') as string,
    });
  });

  it('has nothing to validate without a controller or for a plain-HTTP Ingress', () => {
    const noController = new K8sLab({ ingressController: null });
    const api = noController.place(app('api'));
    const ingress = noController.place(
      proxy('web-ingress', [{ host: 'app.example.com', target: api }], 'ingress'),
    );
    ingress.tls = 'auto';
    expect(acmeProblem(noController.graph, ingress, 'app.example.com')).toBeNull();
    const plain = lab('ingress-nginx', true);
    plain.ingress.tls = 'off';
    expect(acmeProblem(plain.k8s.graph, plain.ingress, 'app.example.com')).toBeNull();
  });
});

describe('Ingress', () => {
  function ingressLab(controller: 'ingress-nginx' | 'traefik' | null) {
    const lab = new K8sLab({ ingressController: controller });
    const api = lab.place(app('api'));
    api.healthcheck = { path: '/health', intervalSec: 10 };
    const ingress = lab.place(
      proxy('web-ingress', [{ host: 'app.example.com', target: api }], 'ingress'),
    );
    lab.dns('app', need(lab.cluster.publicIp, 'ingress IP'));
    return { lab, api, ingress };
  }

  it('routes DNS → controller IP → Ingress rules → Service → policy → pod', () => {
    const { lab, api } = ingressLab('ingress-nginx');
    const result = trace(lab.graph, fromInternet('https://app.example.com'));
    expect(result.outcome).toEqual({ kind: 'reached', target: { type: 'service', id: api.id } });
    expect(layers(result)).toEqual([
      'client',
      'dns',
      'routing',
      'cloud-firewall',
      'k8s-service',
      'ingress',
      'k8s-service',
      'network-policy',
      'container',
    ]);
    expect(hop(result, 'ingress')?.title).toContain('app.example.com');
  });

  it('an Ingress without a controller does nothing, and the trace says why', () => {
    const { lab } = ingressLab(null);
    const result = trace(lab.graph, fromInternet('https://app.example.com'));
    expect(result.outcome).toMatchObject({ kind: 'blocked' });
    expect(result.hops.at(-1)).toMatchObject({ layer: 'ingress', status: 'fail' });
    expect(result.hops.at(-1)?.detail).toContain('Without one nothing answers');
    expect(result.hops.at(-1)?.fix).toContain('ingress controller');
  });

  it('answers 404 for a host no Ingress rule matches', () => {
    const { lab } = ingressLab('traefik');
    lab.dns('other', need(lab.cluster.publicIp, 'ip'));
    const result = trace(lab.graph, fromInternet('https://other.example.com'));
    expect(result.hops.at(-1)).toMatchObject({ layer: 'ingress', status: 'fail' });
    expect(result.outcome).toMatchObject({
      kind: 'blocked',
      symptom: expect.stringContaining('404') as string,
    });
  });

  it('an Ingress backend must be a Service of its own namespace', () => {
    const lab = new K8sLab({ ingressController: 'ingress-nginx' });
    const stagingApi = lab.place(inEnvironment(app('api'), STAGING_ID, 'api-staging'));
    lab.place(proxy('ing', [{ host: 'app.example.com', target: stagingApi }], 'ingress'));
    lab.dns('app', need(lab.cluster.publicIp, 'ip'));
    const result = trace(lab.graph, fromInternet('https://app.example.com'));
    expect(result.hops.at(-1)).toMatchObject({ layer: 'ingress', status: 'fail' });
    expect(result.hops.at(-1)?.title).toContain('another namespace');
  });
});

describe('kube-dns', () => {
  it('resolves a short name inside the namespace', () => {
    const lab = new K8sLab();
    const web = lab.place(app('web'));
    const api = lab.place(app('api'));
    const result = trace(lab.graph, fromService(web, 'http://api:3000'));
    expect(result.outcome).toEqual({ kind: 'reached', target: { type: 'service', id: api.id } });
    expect(hop(result, 'k8s-service')?.title).toContain('api.production.svc.cluster.local');
  });

  it('resolves the qualified name of another namespace and explains it is not isolation', () => {
    const lab = new K8sLab();
    const web = lab.place(app('web'));
    const stagingApi = lab.place(inEnvironment(app('api'), STAGING_ID, 'api-staging'));
    const result = trace(lab.graph, fromService(web, 'http://api.staging.svc.cluster.local:3000'));
    expect(result.outcome).toEqual({
      kind: 'reached',
      target: { type: 'service', id: stagingApi.id },
    });
    const dns = need(hop(result, 'k8s-service'), 'dns hop');
    expect(dns.status).toBe('pass');
    expect(dns.detail).toContain('not a network boundary');
    expect(dns.detail).toContain('nothing isolates namespaces by default');
    expect(hop(result, 'network-policy')?.title).toContain('accepts traffic from everyone');
  });

  it('a short name does not cross namespaces and the hint names the right one', () => {
    const lab = new K8sLab();
    const web = lab.place(app('web'));
    lab.place(inEnvironment(app('billing'), STAGING_ID, 'billing-staging'));
    const result = trace(lab.graph, fromService(web, 'http://billing:3000'));
    expect(result.outcome).toMatchObject({ kind: 'blocked' });
    expect(result.hops.at(-1)?.fix).toContain('billing.staging');
  });

  it('kube-dns does not know a service that runs outside the cluster', () => {
    const lab = new K8sLab();
    const web = lab.place(app('web'));
    const server = lab.graph.hosts[0];
    expect(server).toBeDefined();
    const postgres = database('postgres');
    lab.graph.nodes.push(postgres);
    const result = trace(lab.graph, fromService(web, 'tcp://postgres:5432'));
    expect(result.outcome).toMatchObject({ kind: 'blocked' });
  });

  it('a Docker container cannot reach a pod by name and is told how to expose it', () => {
    const lab = new K8sLab();
    const api = lab.place(app('api'));
    const server = createHost('hetzner', lab.graph, lab.random);
    lab.graph.hosts.push(server);
    const web = app('web');
    deploy(lab.graph, web, server);
    const result = trace(lab.graph, fromService(web, 'http://api:3000'));
    expect(result.hops.at(-1)).toMatchObject({ layer: 'docker-dns', status: 'fail' });
    expect(result.hops.at(-1)?.fix).toContain('NodePort or LoadBalancer');
    expect(api.id).toBe('api');
  });
});

describe('NetworkPolicy', () => {
  function stack(cni: 'calico' | 'cilium' | 'flannel' = 'calico') {
    const lab = new K8sLab({ cni });
    const web = lab.place(app('web'));
    const worker = lab.place(app('worker'));
    const api = lab.place(app('api'));
    const postgres = lab.place(database('postgres'));
    return { lab, web, worker, api, postgres };
  }
  const PRODUCTION = 'env-production';

  it('without a policy every pod reaches every pod, and the trace says it is the default', () => {
    const { lab, web } = stack();
    const result = trace(lab.graph, fromService(web, 'tcp://postgres:5432'));
    expect(result.outcome).toMatchObject({ kind: 'reached' });
    expect(hop(result, 'network-policy')).toMatchObject({ status: 'pass' });
    expect(hop(result, 'network-policy')?.detail).toContain('isolates nothing by default');
  });

  it('default deny drops traffic with a timeout and a fix', () => {
    const { lab, web } = stack();
    lab.policy(PRODUCTION, null);
    const result = trace(lab.graph, fromService(web, 'tcp://postgres:5432'));
    expect(result.outcome).toMatchObject({
      kind: 'blocked',
      symptom: expect.stringContaining('ETIMEDOUT') as string,
    });
    expect(result.hops.at(-1)).toMatchObject({ layer: 'network-policy', status: 'fail' });
    expect(result.hops.at(-1)?.fix).toContain('allows web on port 5432');
  });

  it('allows exactly the sources and ports a rule names', () => {
    const { lab, web, worker, api } = stack();
    lab.policy(PRODUCTION, null);
    lab.policy(PRODUCTION, 'postgres', [{ from: ['api', 'worker'], ports: [5432] }]);
    expect(trace(lab.graph, fromService(api, 'tcp://postgres:5432')).outcome.kind).toBe('reached');
    expect(trace(lab.graph, fromService(worker, 'tcp://postgres:5432')).outcome.kind).toBe(
      'reached',
    );
    expect(trace(lab.graph, fromService(web, 'tcp://postgres:5432')).outcome.kind).toBe('blocked');
    const wrongPort = lab.policy(PRODUCTION, 'api', [{ from: ['web'], ports: [9999] }]);
    expect(wrongPort.ingress).toHaveLength(1);
    expect(trace(lab.graph, fromService(web, 'http://api:3000')).outcome.kind).toBe('blocked');
  });

  it('an empty from list means every pod of the namespace', () => {
    const { lab, web } = stack();
    lab.policy(PRODUCTION, 'postgres', [{}]);
    expect(trace(lab.graph, fromService(web, 'tcp://postgres:5432')).outcome.kind).toBe('reached');
  });

  it('a rule for the ingress controller does not open the pod to its neighbours', () => {
    const { lab, web } = stack();
    lab.policy(PRODUCTION, 'api', [{ ingress: true }]);
    expect(trace(lab.graph, fromService(web, 'http://api:3000')).outcome.kind).toBe('blocked');
  });

  it('the ingress controller needs its own rule on a default-deny namespace', () => {
    const lab = new K8sLab({ ingressController: 'ingress-nginx' });
    const api = lab.place(app('api'));
    lab.place(proxy('ing', [{ host: 'app.example.com', target: api }], 'ingress'));
    lab.dns('app', need(lab.cluster.publicIp, 'ip'));
    lab.policy(PRODUCTION, null);
    const denied = trace(lab.graph, fromInternet('https://app.example.com'));
    expect(denied.hops.at(-1)).toMatchObject({ layer: 'network-policy', status: 'fail' });
    expect(denied.hops.at(-1)?.fix).toContain('ingress controller');
    lab.policy(PRODUCTION, 'api', [{ ingress: true, ports: [3000] }]);
    expect(trace(lab.graph, fromInternet('https://app.example.com')).outcome.kind).toBe('reached');
  });

  it('blocks a pod of another namespace once the target is selected', () => {
    const { lab } = stack();
    const stagingWeb = lab.place(inEnvironment(app('web'), STAGING_ID, 'web-staging'));
    lab.policy(PRODUCTION, null);
    lab.policy(PRODUCTION, 'api', [{ from: ['web'] }]);
    const result = trace(lab.graph, fromService(stagingWeb, 'http://api.production:3000'));
    expect(result.outcome).toMatchObject({ kind: 'blocked' });
    expect(result.hops.at(-1)?.detail).toContain('same namespace');
  });

  it.each(['flannel'] as const)('%s ignores policies: the traffic passes with a warning', (cni) => {
    const { lab, web } = stack(cni);
    lab.policy(PRODUCTION, null);
    const result = trace(lab.graph, fromService(web, 'tcp://postgres:5432'));
    expect(result.outcome.kind).toBe('reached');
    const warning = need(hop(result, 'network-policy'), 'policy hop');
    expect(warning.status).toBe('warn');
    expect(warning.title).toContain('flannel ignores');
    expect(warning.fix).toContain('Calico or Cilium');
  });

  it.each(['calico', 'cilium'] as const)('%s enforces policies', (cni) => {
    const { lab, web } = stack(cni);
    lab.policy(PRODUCTION, null);
    expect(trace(lab.graph, fromService(web, 'tcp://postgres:5432')).outcome.kind).toBe('blocked');
  });
});

describe('readiness', () => {
  it('a pod whose readiness probe cannot pass receives no traffic', () => {
    const lab = new K8sLab();
    const web = lab.place(app('web'));
    const api = lab.place(app('api'));
    api.healthcheck = { path: '/health', intervalSec: 10 };
    api.listen = [{ address: '127.0.0.1', port: 3000, protocol: 'http' }];
    const result = trace(lab.graph, fromService(web, 'http://api:3000'));
    expect(result.hops.at(-1)).toMatchObject({ layer: 'k8s-service', status: 'fail' });
    expect(result.hops.at(-1)?.title).toContain('no ready pods');
    expect(result.hops.at(-1)?.detail).toContain('livenessProbe');
  });

  it('a healthcheck becomes the readinessProbe; without one the trace warns', () => {
    const lab = new K8sLab();
    const web = lab.place(app('web'));
    const api = lab.place(app('api'));
    const warned = trace(lab.graph, fromService(web, 'http://api:3000'));
    expect(
      warned.hops.some((h) => h.status === 'warn' && h.title.includes('no readinessProbe')),
    ).toBe(true);
    api.healthcheck = { path: '/health', intervalSec: 10 };
    const probed = trace(lab.graph, fromService(web, 'http://api:3000'));
    expect(probed.hops.find((h) => h.title.startsWith('Service api'))?.detail).toContain(
      'readinessProbe (GET /health',
    );
    expect(probed.hops.some((h) => h.status === 'warn')).toBe(false);
  });
});

const addresses = (graph: Parameters<typeof kubernetesAddresses>[0]): string[] =>
  [...kubernetesAddresses(graph).nodes.values()].flatMap((nodes) =>
    nodes.flatMap((node) => (node.publicIp === null ? [] : [node.publicIp])),
  );

describe('pods reaching things outside the cluster', () => {
  function rdsLab() {
    const aws = new AwsLab();
    const lab = new K8sLab({ distribution: 'eks' });
    aws.graph.hosts.push(lab.cluster);
    aws.graph.nodes.push(app('api'));
    const cluster = lab.cluster;
    const attached = attachHost(aws.graph, cluster.id, aws.vpc.id, aws.subnet('private-a'));
    expect(attached.ok).toBe(true);
    const rds = aws.rds();
    const db = database('postgres');
    const api = aws.graph.nodes[0];
    if (api === undefined) throw new Error('api');
    deploy(aws.graph, api, cluster);
    if (api.placement?.kubernetes == null) throw new Error('placement');
    deploy(aws.graph, db, rds);
    return { aws, cluster, rds, api };
  }

  it('reaches RDS from the node private IPs when the security group allows the cluster', () => {
    const { aws, cluster, rds, api } = rdsLab();
    const endpoint = need(rds.endpoint, 'endpoint');
    rds.cloudFirewall.inbound = [];
    const blocked = trace(aws.graph, fromService(api, `tcp://${endpoint}:5432`));
    expect(blocked.hops.at(-1)).toMatchObject({ layer: 'cloud-firewall', status: 'fail' });
    rds.cloudFirewall.inbound = [
      {
        id: 'r',
        ports: { from: 5432, to: 5432 },
        protocol: 'tcp',
        source: `sg:${cluster.name}`,
        description: 'nodes',
      },
    ];
    const ok = trace(aws.graph, fromService(api, `tcp://${endpoint}:5432`));
    expect(ok.outcome.kind).toBe('reached');
    expect(ok.hops.map((h) => h.title).join(' ')).toContain(`security group of ${cluster.name}`);
  });

  it('every node address must be allowed, not only the first one', () => {
    const { aws, cluster, rds, api } = rdsLab();
    const nodes = need(kubernetesAddresses(aws.graph).nodes.get(cluster.id), 'nodes');
    const only = need(nodes[0]?.privateIface?.ip, 'first node ip');
    rds.cloudFirewall.inbound = [
      {
        id: 'r',
        ports: { from: 5432, to: 5432 },
        protocol: 'tcp',
        source: `${only}/32`,
        description: 'node 1',
      },
    ];
    const result = trace(
      aws.graph,
      fromService(api, `tcp://${need(rds.endpoint, 'endpoint')}:5432`),
    );
    expect(result.outcome.kind).toBe('blocked');
  });

  it('reaches a server by its public IP only when its firewall allows every node address', () => {
    const lab = new K8sLab();
    const api = lab.place(app('api'));
    const server = createHost('hetzner', lab.graph, lab.random);
    server.hostFirewall = { enabled: false, inbound: [] };
    lab.graph.hosts.push(server);
    const web = app('web');
    deploy(lab.graph, web, server, [pub(80, 3000)]);
    server.cloudFirewall.enabled = true;
    const ip = need(server.publicIp, 'server ip');
    expect(trace(lab.graph, fromService(api, `http://${ip}:80`)).outcome.kind).toBe('blocked');
    for (const address of addresses(lab.graph)) allowIn(server, 80, `${address}/32`);
    const result = trace(lab.graph, fromService(api, `http://${ip}:80`));
    expect(result.outcome.kind).toBe('reached');
  });
});
