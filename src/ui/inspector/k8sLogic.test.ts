import { describe, expect, it } from 'vitest';
import type { InfraGraph } from '../../engine';
import {
  formatPortList,
  hpaReadiness,
  nextPoolName,
  parsePortList,
  policyOverlay,
  spreadPods,
} from './k8sLogic';

const cluster = (metricsServer: boolean) => ({ kubernetes: { metricsServer } });

describe('hpaReadiness', () => {
  it('needs metrics-server first, then a CPU request', () => {
    expect(hpaReadiness(cluster(false), { resources: { cpu: 0, memoryMb: 1 } })).toBe('no-metrics');
    expect(hpaReadiness(cluster(true), { resources: { cpu: 0, memoryMb: 1 } })).toBe('no-requests');
    expect(hpaReadiness(cluster(true), { resources: { cpu: 0.5, memoryMb: 1 } })).toBe('active');
  });
});

describe('parsePortList', () => {
  it('parses, trims and de-duplicates', () => {
    expect(parsePortList('5432, 80,80')).toEqual([5432, 80]);
    expect(parsePortList('')).toEqual([]);
  });
  it('rejects non-ports', () => {
    expect(parsePortList('80, http')).toBeNull();
    expect(parsePortList('70000')).toBeNull();
    expect(parsePortList('0')).toBeNull();
  });
  it('round-trips', () => {
    expect(formatPortList([80, 443])).toBe('80, 443');
  });
});

describe('spreadPods', () => {
  it('deals replicas round-robin over the nodes', () => {
    expect(
      spreadPods(
        [
          { key: 'api', pods: 3 },
          { key: 'db', pods: 1 },
        ],
        2,
      ),
    ).toEqual([
      ['api', 'api'],
      ['api', 'db'],
    ]);
  });
  it('has nowhere to put pods without nodes', () => {
    expect(spreadPods([{ key: 'api', pods: 2 }], 0)).toEqual([]);
  });
});

describe('nextPoolName', () => {
  it('skips taken names', () => {
    expect(nextPoolName(['default'])).toBe('pool-2');
    expect(nextPoolName(['pool-2'])).toBe('pool-3');
  });
});

const graphWith = (networkPolicies: InfraGraph['networkPolicies']): InfraGraph =>
  ({ networkPolicies }) as InfraGraph;

describe('policyOverlay', () => {
  const names = ['web', 'api', 'postgres'];
  it('marks every service denied by a rule-less namespace policy', () => {
    const overlay = policyOverlay(
      graphWith([{ id: 'p', environmentId: 'e', serviceName: null, ingress: [] }]),
      'e',
      names,
    );
    expect([...overlay.denied]).toEqual(names);
    expect(overlay.lines).toEqual([]);
  });
  it('draws allow lines and ingress allowances, ignoring other environments', () => {
    const overlay = policyOverlay(
      graphWith([
        {
          id: 'p',
          environmentId: 'e',
          serviceName: 'postgres',
          ingress: [
            { id: 'r1', fromServices: ['api'], fromIngress: false, ports: [5432] },
            { id: 'r2', fromServices: [], fromIngress: true, ports: [] },
          ],
        },
        { id: 'q', environmentId: 'other', serviceName: null, ingress: [] },
      ]),
      'e',
      names,
    );
    expect(overlay.lines).toEqual([{ from: 'api', to: 'postgres', ports: [5432] }]);
    expect([...overlay.fromIngress]).toEqual(['postgres']);
    expect(overlay.denied.size).toBe(0);
  });
  it('lets every other pod in when a rule names no source', () => {
    const overlay = policyOverlay(
      graphWith([
        {
          id: 'p',
          environmentId: 'e',
          serviceName: 'api',
          ingress: [{ id: 'r', fromServices: [], fromIngress: false, ports: [] }],
        },
      ]),
      'e',
      names,
    );
    expect(overlay.lines.map((l) => l.from)).toEqual(['web', 'postgres']);
  });
});
