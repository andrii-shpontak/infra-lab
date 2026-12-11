import { describe, expect, it } from 'vitest';
import { app, database, findingsOf, graphOf, variable } from '../../testing';
import { brokenReference } from './broken-reference';

describe('broken-reference', () => {
  it('flags a missing key and a missing service', () => {
    const graph = graphOf(
      app('api', [
        variable('DATABASE_URL', '${{db.DATABASE_URL}}'),
        variable('CACHE', '${{cache.REDIS_URL}}'),
      ]),
      database('db'),
    );
    graph.nodes[1]?.variables.splice(0);
    const messages = findingsOf(brokenReference, graph).map((f) => f.message);
    expect(messages).toEqual([
      "api.DATABASE_URL references db.DATABASE_URL, which doesn't exist.",
      'api.CACHE references cache.REDIS_URL, but there is no service with that name.',
    ]);
  });

  it('flags a cycle once, on the variable that holds it', () => {
    const graph = graphOf(app('api', [variable('A', '${{B}}'), variable('B', '${{A}}')]));
    const findings = findingsOf(brokenReference, graph);
    expect(findings.map((f) => f.message)).toEqual([
      'api.A is part of a reference cycle: api.A → api.B → api.A.',
    ]);
    expect(findings.every((f) => f.severity === 'error')).toBe(true);
  });

  it('stays quiet on valid references', () => {
    const graph = graphOf(app('api', [variable('URL', '${{db.DATABASE_URL}}')]), database('db'));
    expect(findingsOf(brokenReference, graph)).toEqual([]);
  });
});
