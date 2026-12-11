import { describe, expect, it } from 'vitest';
import { app, graphOf, variable } from '../testing';
import { resolveNodeVariables } from './resolve';

const get = (graph: ReturnType<typeof graphOf>, id: string, key: string) => {
  const found = resolveNodeVariables(graph, id).find((v) => v.key === key);
  if (!found) throw new Error(`missing ${key}`);
  return found;
};

describe('resolveNodeVariables', () => {
  it('lists builtins first, then user variables in order', () => {
    const graph = graphOf(app('api', [variable('B', '1'), variable('A', '2')]));
    const result = resolveNodeVariables(graph, 'api');
    expect(result.map((v) => [v.key, v.builtin])).toEqual([
      ['HOST', true],
      ['PORT', true],
      ['B', false],
      ['A', false],
    ]);
  });
  it('returns nothing for an unknown node', () => {
    expect(resolveNodeVariables(graphOf(), 'nope')).toEqual([]);
  });
  it('resolves self references and builtins', () => {
    const graph = graphOf(
      app('api', [variable('BASE', 'http://${{HOST}}:${{PORT}}'), variable('URL', '${{BASE}}/v1')]),
    );
    expect(get(graph, 'api', 'URL')).toMatchObject({ value: 'http://api:3000/v1', problems: [] });
  });
  it('resolves cross references', () => {
    const graph = graphOf(
      app('api', [variable('DB', '${{db.URL}}')]),
      app('db', [variable('URL', 'pg://${{HOST}}')]),
    );
    expect(get(graph, 'api', 'DB').value).toBe('pg://db');
  });
  it('resolves a chain through three nodes', () => {
    const graph = graphOf(
      app('a', [variable('X', '${{b.X}}')]),
      app('b', [variable('X', '${{c.X}}')]),
      app('c', [variable('X', 'end')]),
    );
    expect(get(graph, 'a', 'X')).toMatchObject({ value: 'end', problems: [] });
  });
  it('reports a missing node and keeps the raw text', () => {
    const graph = graphOf(app('api', [variable('DB', 'x-${{ghost.URL}}-y')]));
    const resolved = get(graph, 'api', 'DB');
    expect(resolved.value).toBe('x-${{ghost.URL}}-y');
    expect(resolved.problems).toEqual([{ kind: 'missing-node', ref: '${{ghost.URL}}' }]);
  });
  it('reports a missing key', () => {
    const graph = graphOf(app('api', [variable('DB', '${{db.NOPE}}')]), app('db'));
    const resolved = get(graph, 'api', 'DB');
    expect(resolved.value).toBe('${{db.NOPE}}');
    expect(resolved.problems).toEqual([{ kind: 'missing-key', ref: '${{db.NOPE}}' }]);
  });
  it('reports a missing local key', () => {
    const graph = graphOf(app('api', [variable('A', '${{B}}')]));
    expect(get(graph, 'api', 'A').problems).toEqual([{ kind: 'missing-key', ref: '${{B}}' }]);
  });
  it('detects a self-referencing variable', () => {
    const graph = graphOf(app('api', [variable('A', '${{A}}')]));
    expect(get(graph, 'api', 'A').problems).toEqual([
      { kind: 'cycle', ref: '${{A}}', path: ['api.A', 'api.A'] },
    ]);
  });
  it('detects a cycle within one node', () => {
    const graph = graphOf(app('api', [variable('A', '${{B}}'), variable('B', '${{A}}')]));
    const problems = get(graph, 'api', 'A').problems;
    expect(problems).toEqual([{ kind: 'cycle', ref: '${{A}}', path: ['api.A', 'api.B', 'api.A'] }]);
  });
  it('detects a cycle between two nodes from either side', () => {
    const graph = graphOf(
      app('a', [variable('X', '${{b.X}}')]),
      app('b', [variable('X', '${{a.X}}')]),
    );
    expect(get(graph, 'a', 'X').problems[0]).toEqual({
      kind: 'cycle',
      ref: '${{a.X}}',
      path: ['a.X', 'b.X', 'a.X'],
    });
    expect(get(graph, 'b', 'X').problems[0]).toMatchObject({
      kind: 'cycle',
      path: ['b.X', 'a.X', 'b.X'],
    });
  });
  it('inherits secrecy transitively', () => {
    const graph = graphOf(
      app('db', [variable('PASS', 'p', true), variable('URL', 'pg://${{PASS}}@${{HOST}}')]),
      app('api', [
        variable('DB', '${{db.URL}}'),
        variable('COPY', '${{DB}}'),
        variable('PLAIN', 'x'),
      ]),
    );
    expect(get(graph, 'db', 'URL').secret).toBe(true);
    expect(get(graph, 'api', 'DB').secret).toBe(true);
    expect(get(graph, 'api', 'COPY').secret).toBe(true);
    expect(get(graph, 'api', 'PLAIN').secret).toBe(false);
    expect(get(graph, 'api', 'HOST').secret).toBe(false);
  });
});
