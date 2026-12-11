import { describe, expect, it } from 'vitest';
import { app, findingsOf, graphOf, variable } from '../../testing';
import { plainSecret } from './plain-secret';

describe('plain-secret', () => {
  it.each([
    'JWT_SECRET',
    'DB_PASSWORD',
    'API_KEY',
    'GITHUB_TOKEN',
    'ROOT_PASS',
    'PRIVATE_KEY',
    'AWS_CREDENTIALS',
  ])('flags %s', (key) => {
    const graph = graphOf(app('api', [variable(key, 'hunter2')]));
    expect(findingsOf(plainSecret, graph).map((f) => f.message)).toEqual([
      `api.${key} looks like a secret but isn't marked secret.`,
    ]);
  });

  it('stays quiet for marked secrets, references, empty values and ordinary keys', () => {
    const graph = graphOf(
      app('api', [
        variable('JWT_SECRET', 'x', true),
        variable('DB_PASSWORD', '${{db.PASSWORD}}'),
        variable('API_TOKEN', ''),
        variable('NODE_ENV', 'production'),
        variable('SECRET_NAME', 'x'),
      ]),
    );
    expect(findingsOf(plainSecret, graph)).toEqual([]);
  });
});
