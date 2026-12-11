import { describe, expect, it } from 'vitest';
import { PRODUCTION_ID, findingsOf, productionAndStaging, productionStack } from '../../testing';
import { crossEnvironmentRoute } from './cross-environment-route';

describe('cross-environment-route', () => {
  it('is quiet when every route stays in its environment', () => {
    expect(findingsOf(crossEnvironmentRoute, productionAndStaging('new-servers').graph)).toEqual(
      [],
    );
    expect(findingsOf(crossEnvironmentRoute, productionStack().graph)).toEqual([]);
  });

  it('flags a proxy routing to a service of another environment', () => {
    const { graph, at, stagingId } = productionAndStaging('new-servers');
    const caddy = at(PRODUCTION_ID, 'caddy');
    const stagingApi = at(stagingId, 'api');
    if (caddy.kind !== 'proxy') throw new Error('proxy expected');
    caddy.routes.push({
      id: 'stage',
      host: 'api.stage.example.com',
      pathPrefix: '/',
      targetId: stagingApi.id,
      targetPort: 3000,
    });
    expect(findingsOf(crossEnvironmentRoute, graph)).toEqual([
      {
        ruleId: 'cross-environment-route',
        severity: 'warning',
        message: 'production/caddy routes api.stage.example.com/ to staging/api.',
        fix: "Give staging its own proxy, or accept that both environments now depend on one proxy's config and restarts.",
        docsUrl: crossEnvironmentRoute.docsUrl,
        at: [
          { type: 'service', id: caddy.id },
          { type: 'service', id: stagingApi.id },
        ],
        trace: null,
      },
    ]);
  });
});
