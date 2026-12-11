import { describe, expect, it } from 'vitest';
import { suggestTargets, trace } from '../../engine';
import { K8sLab, PRODUCTION_ID, app, database } from '../../engine/testing';
import { sourceFor } from './traceForm';

describe('tracing from a service on a cluster', () => {
  it('accepts the bare postgres:5432 target the Trace tab form sends, and offers it as a chip', () => {
    const lab = new K8sLab({ cni: 'calico' });
    const api = lab.place(app('api'));
    lab.place(database('postgres'));
    lab.policy(PRODUCTION_ID, null);
    const source = sourceFor(`service:${api.id}`, '');

    expect(suggestTargets(lab.graph, source).map((s) => s.label)).toContain('postgres:5432');

    const blocked = trace(lab.graph, { source, target: 'postgres:5432' });
    expect(blocked.outcome.kind).toBe('blocked');
    expect(
      blocked.hops.some((hop) => hop.layer === 'network-policy' && hop.status === 'fail'),
    ).toBe(true);

    lab.policy(PRODUCTION_ID, 'postgres', [{ from: ['api'], ports: [5432] }]);
    const allowed = trace(lab.graph, { source, target: 'postgres:5432' });
    expect(allowed.outcome.kind).toBe('reached');
  });
});
