import { describe, expect, it } from 'vitest';
import {
  PRODUCTION_ID,
  findingsOf,
  graphWithStaging,
  app,
  inEnvironment,
  productionAndStaging,
  variable,
  STAGING_ID,
} from '../../testing';
import { sharedSecret } from './shared-secret';

describe('shared-secret', () => {
  it('flags a secret copied into another environment, naming the less important side', () => {
    const { graph, at, stagingId } = productionAndStaging('none');
    const findings = findingsOf(sharedSecret, graph);
    expect(findings.map((f) => f.message)).toEqual([
      'staging/api.JWT_SECRET has the same value as production/api.JWT_SECRET. A leak from staging unlocks production.',
      'staging/postgres.POSTGRES_PASSWORD has the same value as production/postgres.POSTGRES_PASSWORD. A leak from staging unlocks production.',
    ]);
    expect(findings[0]).toMatchObject({
      fix: "Generate a new value for JWT_SECRET in staging/api's Variables tab.",
      at: [
        { type: 'service', id: at(stagingId, 'api').id },
        { type: 'service', id: at(PRODUCTION_ID, 'api').id },
      ],
    });
  });

  it('is quiet once the secrets differ', () => {
    const { graph, at, stagingId } = productionAndStaging('none');
    for (const node of [at(stagingId, 'api'), at(stagingId, 'postgres')]) {
      for (const secret of node.variables.filter((v) => v.secret)) secret.value = 'new-value';
    }
    expect(findingsOf(sharedSecret, graph)).toEqual([]);
  });

  it('ignores equal values inside one environment, plain variables, references and empty values', () => {
    const graph = graphWithStaging(
      app('api', [variable('A', 'same', true), variable('PLAIN', 'x'), variable('E', '', true)]),
      app('worker', [variable('A', 'same', true)]),
      inEnvironment(
        app('api', [
          variable('PLAIN', 'x'),
          variable('E', '', true),
          variable('R', '${{db.X}}', true),
        ]),
        STAGING_ID,
        's-api',
      ),
      app('web', [variable('R', '${{db.X}}', true)]),
    );
    expect(findingsOf(sharedSecret, graph)).toEqual([]);
  });

  it('reports each pair once, from the development side, for three environments', () => {
    const graph = graphWithStaging(
      app('api', [variable('K', 'v', true)]),
      inEnvironment(app('api', [variable('K', 'v', true)]), STAGING_ID, 's-api'),
      inEnvironment(app('api', [variable('K', 'v', true)]), 'env-dev', 'd-api'),
    );
    graph.environments.push({ id: 'env-dev', name: 'dev', tier: 'development' });
    expect(findingsOf(sharedSecret, graph).map((f) => f.message)).toEqual([
      'staging/api.K has the same value as production/api.K. A leak from staging unlocks production.',
      'dev/api.K has the same value as production/api.K. A leak from dev unlocks production.',
      'dev/api.K has the same value as staging/api.K. A leak from dev unlocks staging.',
    ]);
  });
});
