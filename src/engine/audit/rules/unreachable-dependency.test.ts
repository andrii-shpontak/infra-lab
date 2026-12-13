import { describe, expect, it } from 'vitest';
import {
  app,
  database,
  deploy,
  findingsOf,
  first,
  K8sLab,
  graphWithHosts,
  proxy,
  variable,
} from '../../testing';
import { createCounterRandom } from '../../counterRandom';
import { buildBaseline } from '../../../content/incidents/baselines';
import { runAudit } from '../run';
import { unreachableDependency } from './unreachable-dependency';

describe('unreachable-dependency', () => {
  it('flags a reference to a service that Docker DNS cannot see', () => {
    const { graph, hosts } = graphWithHosts('aws', 'hetzner');
    const api = app('api', [variable('DATABASE_URL', 'postgres://${{db.HOST}}:${{db.PORT}}/app')]);
    deploy(graph, api, first(hosts));
    deploy(graph, database('db'), hosts[1] ?? first(hosts));
    const [finding, ...rest] = findingsOf(unreachableDependency, graph);
    expect(rest).toEqual([]);
    expect(finding).toMatchObject({
      ruleId: 'unreachable-dependency',
      severity: 'error',
      message: "api can't reach db: Docker DNS can't see db from api.",
      trace: { source: { kind: 'service', nodeId: 'api' }, target: 'postgres://db/app' },
    });
    expect(finding?.docsUrl).toBe('https://docs.docker.com/engine/network/#dns-services');
    expect(finding?.at[0]).toEqual({ type: 'service', id: 'db' });
  });

  it('flags a proxy route whose upstream fails', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    const api = app('api');
    api.listen = [{ address: '127.0.0.1', port: 3000, protocol: 'http' }];
    deploy(graph, api, first(hosts));
    deploy(graph, proxy('gw', [{ target: api }]), first(hosts));
    expect(findingsOf(unreachableDependency, graph).map((f) => f.message)).toEqual([
      "gw can't reach api: api listens on 127.0.0.1:3000.",
    ]);
  });

  it('stays quiet when everything is on one server', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    deploy(
      graph,
      app('api', [variable('DATABASE_URL', 'postgres://${{db.HOST}}:${{db.PORT}}/app')]),
      first(hosts),
    );
    deploy(graph, database('db'), first(hosts));
    expect(findingsOf(unreachableDependency, graph)).toEqual([]);
  });

  it('ignores services that are not deployed', () => {
    const { graph } = graphWithHosts('hetzner');
    graph.nodes.push(
      app('api', [variable('DATABASE_URL', 'postgres://${{db.HOST}}:${{db.PORT}}/app')]),
      database('db'),
    );
    expect(findingsOf(unreachableDependency, graph)).toEqual([]);
  });

  describe('ingress on a cluster', () => {
    const labWithIngress = (): K8sLab => {
      const lab = new K8sLab({ ingressController: 'ingress-nginx' });
      const api = lab.place(app('api'));
      lab.place(proxy('ing', [{ host: 'app.example.com', target: api }], 'ingress'));
      return lab;
    };

    it('is quiet when the policy allows the ingress controller', () => {
      const lab = labWithIngress();
      lab.policy('env-production', 'api', [{ ingress: true, ports: [3000] }]);
      expect(findingsOf(unreachableDependency, lab.graph)).toEqual([]);
    });

    it('still flags a policy that does not allow the ingress controller', () => {
      const lab = labWithIngress();
      lab.policy('env-production', 'api', [{ from: ['web'], ports: [3000] }]);
      expect(findingsOf(unreachableDependency, lab.graph).map((f) => f.message)).toEqual([
        expect.stringContaining("ing can't reach api: NetworkPolicy drops the ingress controller"),
      ]);
    });
  });

  it('stays quiet for a proxy that dials an upstream on another server by its private address', () => {
    const { graph } = buildBaseline('two-servers', 'test', createCounterRandom(), new Date(0));
    const ids = runAudit(graph, new Set()).map((finding) => finding.ruleId);
    expect(ids).not.toContain('unreachable-dependency');
  });
});
