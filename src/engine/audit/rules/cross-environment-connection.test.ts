import { describe, expect, it } from 'vitest';
import { PRODUCTION_ID, findingsOf, productionAndStaging, productionStack } from '../../testing';
import { crossEnvironmentConnection } from './cross-environment-connection';

describe('cross-environment-connection', () => {
  it('is quiet for a copy that resolves its own services', () => {
    const { graph } = productionAndStaging('new-servers');
    expect(findingsOf(crossEnvironmentConnection, graph)).toEqual([]);
  });

  it('is quiet in a single environment', () => {
    expect(findingsOf(crossEnvironmentConnection, productionStack().graph)).toEqual([]);
  });

  it('flags a staging service whose variable points at a production address', () => {
    const { graph, at, stagingId, host } = productionAndStaging('new-servers');
    const stagingApi = at(stagingId, 'api');
    const productionPostgres = at(PRODUCTION_ID, 'postgres');
    const productionIp = host.publicIp ?? '';
    const variable = stagingApi.variables.find((v) => v.key === 'DATABASE_URL');
    if (variable === undefined) throw new Error('DATABASE_URL expected');
    variable.value = `postgresql://app:pw@${productionIp}:5432/app`;
    if (productionPostgres.placement === null) throw new Error('placement expected');
    productionPostgres.placement.publish = [
      { hostAddress: '0.0.0.0', hostPort: 5432, containerPort: 5432, protocol: 'tcp' },
    ];
    host.hostFirewall = { enabled: false, inbound: [] };

    const [finding] = findingsOf(crossEnvironmentConnection, graph);
    expect(finding).toMatchObject({
      ruleId: 'cross-environment-connection',
      severity: 'error',
      message: 'staging/api reaches production/postgres through DATABASE_URL.',
      fix: 'Point DATABASE_URL at a staging service, e.g. ${{postgres.DATABASE_URL}}.',
      at: [
        { type: 'service', id: stagingApi.id },
        { type: 'service', id: productionPostgres.id },
      ],
      trace: { source: { kind: 'service', nodeId: stagingApi.id } },
    });
    expect(findingsOf(crossEnvironmentConnection, graph)).toHaveLength(1);
  });

  it('flags a service that only sees the other environment through Docker DNS', () => {
    const { graph, at, stagingId } = productionAndStaging('same-servers');
    const stagingPostgres = at(stagingId, 'postgres');
    stagingPostgres.placement = null;
    const [finding] = findingsOf(crossEnvironmentConnection, graph);
    expect(finding?.message).toBe('staging/api reaches production/postgres through DATABASE_URL.');
  });
});
