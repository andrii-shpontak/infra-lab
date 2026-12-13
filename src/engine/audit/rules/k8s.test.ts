import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../../counterRandom';
import { createHost } from '../../graph/factories';
import {
  app,
  database,
  deploy,
  findingsOf,
  graphWithHosts,
  inEnvironment,
  K8sLab,
  proxy,
  STAGING_ID,
} from '../../testing';
import { acmeCannotValidate } from './acme-cannot-validate';
import { databaseNoVolume } from './database-no-volume';
import { databaseExposed } from './database-exposed';
import { k8sDbNoPvc } from './k8s-db-no-pvc';
import { k8sHpaNoMetrics, k8sHpaNoRequests } from './k8s-hpa';
import { k8sIngressNoController } from './k8s-ingress-no-controller';
import { k8sNoCertManager } from './k8s-no-cert-manager';
import { k8sNoNetworkPolicy } from './k8s-no-network-policy';
import { k8sPolicyIgnored } from './k8s-policy-ignored';
import { k8sSingleReplicaProd } from './k8s-single-replica-prod';
import { noFirewall } from './no-firewall';

const PRODUCTION = 'env-production';

describe('k8s-no-network-policy', () => {
  it('flags a namespace with pods and no select-all policy, once per namespace', () => {
    const lab = new K8sLab();
    lab.place(app('api'));
    lab.place(app('web'));
    lab.place(inEnvironment(app('api'), STAGING_ID, 'api-staging'));
    const findings = findingsOf(k8sNoNetworkPolicy, lab.graph);
    expect(findings.map((finding) => finding.message)).toEqual([
      expect.stringContaining('Namespace production'),
      expect.stringContaining('Namespace staging'),
    ]);
    expect(findings[0]).toMatchObject({ severity: 'tip' });
  });

  it('is satisfied by a policy that selects every pod, even one that allows something', () => {
    const lab = new K8sLab();
    lab.place(app('api'));
    lab.policy(PRODUCTION, null, [{ from: ['web'] }]);
    expect(findingsOf(k8sNoNetworkPolicy, lab.graph)).toEqual([]);
  });

  it('ignores a namespace with no pods and a policy for one service only', () => {
    const lab = new K8sLab();
    lab.place(app('api'));
    lab.policy(PRODUCTION, 'api');
    expect(findingsOf(k8sNoNetworkPolicy, lab.graph)).toHaveLength(1);
    expect(findingsOf(k8sNoNetworkPolicy, new K8sLab().graph)).toEqual([]);
  });
});

describe('k8s-policy-ignored', () => {
  it('warns when a policy exists on flannel and only then', () => {
    const lab = new K8sLab({ cni: 'flannel' });
    lab.place(app('api'));
    expect(findingsOf(k8sPolicyIgnored, lab.graph)).toEqual([]);
    lab.policy(PRODUCTION, null);
    expect(findingsOf(k8sPolicyIgnored, lab.graph)).toMatchObject([
      { severity: 'warning', message: expect.stringContaining('flannel') as string },
    ]);
    lab.settings.cni = 'calico';
    expect(findingsOf(k8sPolicyIgnored, lab.graph)).toEqual([]);
  });
});

describe('HPA rules', () => {
  it('k8s-hpa-no-metrics: autoscaling needs metrics-server', () => {
    const lab = new K8sLab({ metricsServer: false });
    const api = lab.place(app('api'));
    expect(findingsOf(k8sHpaNoMetrics, lab.graph)).toEqual([]);
    api.autoscaling = { min: 2, max: 5, targetCpuPercent: 70 };
    expect(findingsOf(k8sHpaNoMetrics, lab.graph)).toMatchObject([{ severity: 'warning' }]);
    lab.settings.metricsServer = true;
    expect(findingsOf(k8sHpaNoMetrics, lab.graph)).toEqual([]);
  });

  it('k8s-hpa-no-metrics ignores autoscaling outside a cluster', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    const api = app('api');
    api.autoscaling = { min: 1, max: 3, targetCpuPercent: 70 };
    deploy(graph, api, hosts[0] ?? createHost('hetzner', graph, createCounterRandom()));
    expect(findingsOf(k8sHpaNoMetrics, graph)).toEqual([]);
  });

  it('k8s-hpa-no-requests: no CPU request leaves the HPA nothing to divide by', () => {
    const lab = new K8sLab({ metricsServer: true });
    const api = lab.place(app('api'));
    api.autoscaling = { min: 2, max: 5, targetCpuPercent: 70 };
    expect(findingsOf(k8sHpaNoRequests, lab.graph)).toEqual([]);
    api.resources = { cpu: 0, memoryMb: 512 };
    expect(findingsOf(k8sHpaNoRequests, lab.graph)).toMatchObject([{ severity: 'warning' }]);
  });
});

describe('k8s-ingress-no-controller', () => {
  it('is an error until the cluster has a controller', () => {
    const lab = new K8sLab();
    const api = lab.place(app('api'));
    lab.place(proxy('ing', [{ host: 'app.example.com', target: api }], 'ingress'));
    expect(findingsOf(k8sIngressNoController, lab.graph)).toMatchObject([{ severity: 'error' }]);
    lab.settings.ingressController = 'traefik';
    expect(findingsOf(k8sIngressNoController, lab.graph)).toEqual([]);
  });
});

describe('k8s-no-cert-manager', () => {
  it('is an error for an automatic-TLS Ingress on a cluster without cert-manager', () => {
    const lab = new K8sLab({ ingressController: 'ingress-nginx', certManager: false });
    const api = lab.place(app('api'));
    const ingress = lab.place(proxy('ing', [{ host: 'app.example.com', target: api }], 'ingress'));
    ingress.tls = 'auto';
    expect(findingsOf(k8sNoCertManager, lab.graph)).toMatchObject([{ severity: 'error' }]);
    ingress.tls = 'origin-ca';
    expect(findingsOf(k8sNoCertManager, lab.graph)).toEqual([]);
    ingress.tls = 'auto';
    lab.settings.certManager = true;
    expect(findingsOf(k8sNoCertManager, lab.graph)).toEqual([]);
  });
});

describe('acme-cannot-validate on an Ingress', () => {
  const lab = (withDns: boolean) => {
    const k8s = new K8sLab({ ingressController: 'traefik' });
    const api = k8s.place(app('api'));
    const ingress = k8s.place(proxy('ing', [{ host: 'app.example.com', target: api }], 'ingress'));
    ingress.tls = 'auto';
    if (withDns) k8s.dns('app', k8s.cluster.publicIp ?? '');
    return k8s;
  };

  it('reports the cert-manager self-check error when the name has no DNS record', () => {
    expect(findingsOf(acmeCannotValidate, lab(false).graph)).toMatchObject([
      {
        severity: 'error',
        message: expect.stringContaining('failed to perform self check') as string,
      },
    ]);
  });

  it('is quiet once the name reaches the Ingress', () => {
    expect(findingsOf(acmeCannotValidate, lab(true).graph)).toEqual([]);
  });
});

describe('k8s-db-no-pvc', () => {
  it('flags a database in a cluster without a volume, and database-no-volume stays quiet about it', () => {
    const lab = new K8sLab();
    const postgres = lab.place(database('postgres'));
    postgres.volume = null;
    expect(findingsOf(k8sDbNoPvc, lab.graph)).toMatchObject([{ severity: 'warning' }]);
    expect(findingsOf(databaseNoVolume, lab.graph)).toEqual([]);
    postgres.volume = { sizeGb: 10 };
    expect(findingsOf(k8sDbNoPvc, lab.graph)).toEqual([]);
  });
});

describe('k8s-single-replica-prod', () => {
  it('flags one replica in production only, and not when the HPA keeps two', () => {
    const lab = new K8sLab();
    const api = lab.place(app('api'));
    lab.place(inEnvironment(app('api'), STAGING_ID, 'api-staging'));
    expect(findingsOf(k8sSingleReplicaProd, lab.graph).map((f) => f.at[0])).toEqual([
      { type: 'service', id: api.id },
    ]);
    api.replicas = 2;
    expect(findingsOf(k8sSingleReplicaProd, lab.graph)).toEqual([]);
    api.replicas = 1;
    api.autoscaling = { min: 2, max: 4, targetCpuPercent: 70 };
    expect(findingsOf(k8sSingleReplicaProd, lab.graph)).toEqual([]);
  });
});

describe('existing rules on a cluster', () => {
  it('a cluster with a public IP and no cloud firewall is not "a public server without a firewall"', () => {
    expect(findingsOf(noFirewall, new K8sLab().graph)).toEqual([]);
  });

  it('a LoadBalancer database is exposed to the internet', () => {
    const lab = new K8sLab();
    lab.place(database('postgres'), 'LoadBalancer');
    expect(findingsOf(databaseExposed, lab.graph).length).toBeGreaterThan(0);
  });
});
