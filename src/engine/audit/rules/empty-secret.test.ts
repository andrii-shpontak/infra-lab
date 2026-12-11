import { describe, expect, it } from 'vitest';
import {
  STAGING_ID,
  app,
  findingsOf,
  graphOf,
  graphWithStaging,
  inEnvironment,
  variable,
} from '../../testing';
import { emptySecret } from './empty-secret';

describe('empty-secret', () => {
  it('flags a secret with no value, naming the environment when there are several', () => {
    const graph = graphWithStaging(
      app('worker', [variable('API_TOKEN', '', true)]),
      inEnvironment(app('worker', [variable('API_TOKEN', '', true)]), STAGING_ID, 's-worker'),
    );
    expect(findingsOf(emptySecret, graph)).toEqual([
      {
        ruleId: 'empty-secret',
        severity: 'warning',
        message: 'production/worker.API_TOKEN is empty.',
        fix: "Set a value in production/worker's Variables tab.",
        docsUrl: emptySecret.docsUrl,
        at: [{ type: 'service', id: 'worker' }],
        trace: null,
      },
      expect.objectContaining({ message: 'staging/worker.API_TOKEN is empty.' }),
    ]);
  });

  it('uses the plain service name in a single-environment project', () => {
    const graph = graphOf(app('worker', [variable('API_TOKEN', '', true)]));
    expect(findingsOf(emptySecret, graph).map((f) => f.message)).toEqual([
      'worker.API_TOKEN is empty.',
    ]);
  });

  it('is quiet for filled secrets and for empty plain variables', () => {
    const graph = graphOf(
      app('worker', [variable('API_TOKEN', 'x', true), variable('OPTIONAL', '')]),
    );
    expect(findingsOf(emptySecret, graph)).toEqual([]);
  });
});
