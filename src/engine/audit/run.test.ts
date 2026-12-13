import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../counterRandom';
import { PROJECT_TEMPLATES } from '../../content/templates';
import {
  STAGING,
  STAGING_ID,
  app,
  database,
  deploy,
  first,
  graphOf,
  graphWithHosts,
  inEnvironment,
  pub,
} from '../testing';
import { AUDIT_RULES } from './rules';
import { runAudit } from './run';

describe('AUDIT_RULES', () => {
  it('lists the rules in contract order with unique ids', () => {
    expect(AUDIT_RULES.map((rule) => rule.id)).toEqual([
      'unreachable-dependency',
      'broken-reference',
      'database-exposed',
      'dead-publish',
      'port-conflict',
      'ssh-open-to-world',
      'docker-bypasses-ufw',
      'no-firewall',
      'proxy-bypass',
      'stale-dns-record',
      'plain-secret',
      'database-no-volume',
      'no-healthcheck',
      'cross-environment-connection',
      'cross-environment-route',
      'shared-secret',
      'empty-secret',
      'environments-share-network',
      'route-not-reachable',
      'acme-cannot-validate',
      'no-health-checks-in-pool',
      'pool-exceeds-db-connections',
      'active-without-healthcheck',
      'cloudflare-flexible',
      'cloudflare-origin-open',
      'rds-public',
      'private-subnet-no-egress',
      'k8s-no-network-policy',
      'k8s-policy-ignored',
      'k8s-hpa-no-requests',
      'k8s-hpa-no-metrics',
      'k8s-ingress-no-controller',
      'k8s-no-cert-manager',
      'k8s-db-no-pvc',
      'k8s-single-replica-prod',
      'container-oom',
      'disk-full',
      'disk-almost-full',
      'database-no-backup',
    ]);
    for (const rule of AUDIT_RULES) {
      expect(rule.docsUrl).toMatch(/^https:\/\//);
      expect(rule.rationale).not.toBe('');
    }
  });
});

describe('runAudit', () => {
  const exposed = () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    const db = database('db');
    db.volume = null;
    deploy(graph, db, first(hosts), [pub(5432)]);
    deploy(graph, app('api'), first(hosts), [pub(3000)]);
    return graph;
  };

  it('sorts errors before warnings before tips, keeping rule order inside a severity', () => {
    const findings = runAudit(exposed(), new Set());
    expect(findings.map((f) => f.ruleId)).toEqual([
      'database-exposed',
      'ssh-open-to-world',
      'no-firewall',
      'database-no-volume',
      'no-healthcheck',
    ]);
    expect(findings.map((f) => f.severity)).toEqual([
      'error',
      'warning',
      'warning',
      'warning',
      'tip',
    ]);
  });

  it('skips disabled rules', () => {
    const findings = runAudit(exposed(), new Set(['database-exposed', 'no-healthcheck']));
    expect(findings.map((f) => f.ruleId)).toEqual([
      'ssh-open-to-world',
      'no-firewall',
      'database-no-volume',
    ]);
  });

  it('is empty for an empty project', () => {
    expect(runAudit(graphOf(), new Set())).toEqual([]);
  });

  it('tags each finding with the environment of its first service, or null for shared infrastructure', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    graph.environments.push({ ...STAGING });
    const stagingApi = inEnvironment(app('api'), STAGING_ID);
    deploy(graph, stagingApi, first(hosts), [pub(3000)]);
    const findings = runAudit(graph, new Set());
    const noFirewall = findings.find((f) => f.ruleId === 'no-firewall');
    const noHealthcheck = findings.find((f) => f.ruleId === 'no-healthcheck');
    expect(noFirewall?.environmentId).toBeNull();
    expect(noHealthcheck?.environmentId).toBe(STAGING_ID);
  });

  it('is deterministic', () => {
    expect(runAudit(exposed(), new Set())).toEqual(runAudit(exposed(), new Set()));
  });
});

describe('runAudit on the templates', () => {
  const graphOf = (id: string) => {
    const template = PROJECT_TEMPLATES.find((t) => t.id === id);
    if (!template) throw new Error('template expected');
    return template.build(createCounterRandom(), new Date('2026-01-01T00:00:00.000Z')).graph;
  };

  it('multi-cloud has exactly one error: api cannot reach postgres', () => {
    const errors = runAudit(graphOf('multi-cloud'), new Set()).filter(
      (f) => f.severity === 'error',
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      ruleId: 'unreachable-dependency',
      message: "api can't reach postgres: Docker DNS can't see postgres from api.",
    });
    expect(errors[0]?.trace?.source).toMatchObject({ kind: 'service' });
  });

  it('fullstack has no errors', () => {
    expect(runAudit(graphOf('fullstack'), new Set()).filter((f) => f.severity === 'error')).toEqual(
      [],
    );
  });

  it('the blank and node-postgres templates have no errors', () => {
    for (const id of ['blank', 'node-postgres']) {
      expect(runAudit(graphOf(id), new Set()).filter((f) => f.severity === 'error')).toEqual([]);
    }
  });
});
