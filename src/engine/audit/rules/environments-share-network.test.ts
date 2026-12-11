import { describe, expect, it } from 'vitest';
import { createDockerNetwork } from '../../graph/factories';
import {
  PRODUCTION_ID,
  findingsOf,
  first,
  productionAndStaging,
  productionStack,
} from '../../testing';
import { environmentsShareNetwork } from './environments-share-network';

describe('environments-share-network', () => {
  it('flags one network used by services of two environments', () => {
    const { graph, host, at, stagingId } = productionAndStaging('same-servers');
    const findings = findingsOf(environmentsShareNetwork, graph);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toEqual({
      ruleId: 'environments-share-network',
      severity: 'warning',
      message: `production and staging share Docker network default on ${host.name}.`,
      fix: `Create a separate Docker network for staging on ${host.name} and move its services there.`,
      docsUrl: environmentsShareNetwork.docsUrl,
      at: [
        { type: 'host', id: host.id },
        { type: 'service', id: at(stagingId, 'caddy').id },
        { type: 'service', id: at(PRODUCTION_ID, 'caddy').id },
      ],
      trace: null,
    });
  });

  it('is quiet when each environment has its own server', () => {
    expect(findingsOf(environmentsShareNetwork, productionAndStaging('new-servers').graph)).toEqual(
      [],
    );
  });

  it('is quiet when staging sits on its own network of the same server', () => {
    const { graph, host, random, at, stagingId } = productionAndStaging('same-servers');
    const network = createDockerNetwork(host, random);
    host.dockerNetworks.push(network);
    for (const name of ['caddy', 'api', 'postgres']) {
      const placement = at(stagingId, name).placement;
      if (placement !== null) placement.dockerNetworkIds = [network.id];
    }
    expect(findingsOf(environmentsShareNetwork, graph)).toEqual([]);
  });

  it('is quiet with one environment', () => {
    expect(findingsOf(environmentsShareNetwork, productionStack().graph)).toEqual([]);
  });

  it('reports one finding per shared network', () => {
    const { graph, host, random, at, stagingId } = productionAndStaging('same-servers');
    const extra = createDockerNetwork(host, random);
    host.dockerNetworks.push(extra);
    for (const [environmentId, name] of [
      [PRODUCTION_ID, 'api'],
      [stagingId, 'api'],
    ] as const) {
      at(environmentId, name).placement?.dockerNetworkIds.push(extra.id);
    }
    expect(findingsOf(environmentsShareNetwork, graph).map((f) => f.message)).toEqual([
      `production and staging share Docker network ${first(host.dockerNetworks).name} on ${host.name}.`,
      `production and staging share Docker network ${extra.name} on ${host.name}.`,
    ]);
  });
});
