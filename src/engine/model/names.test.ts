import { describe, expect, it } from 'vitest';
import { PRODUCTION_ID, STAGING_ID, app, graphWithStaging, graphOf, variable } from '../testing';
import { uniqueName, validateNodeName, validateVariableKey } from './names';

describe('validateNodeName', () => {
  const graph = graphOf(app('api'));
  it('accepts valid names', () => {
    for (const name of ['a', 'web-2', 'postgres', 'a'.repeat(63)]) {
      expect(validateNodeName(name, graph, PRODUCTION_ID)).toBeNull();
    }
  });
  it('rejects invalid names', () => {
    for (const name of ['', 'Api', '1api', 'api-', 'a_b', 'a b', 'a'.repeat(64)]) {
      expect(validateNodeName(name, graph, PRODUCTION_ID)).not.toBeNull();
    }
  });
  it('rejects duplicates but allows own name', () => {
    expect(validateNodeName('api', graph, PRODUCTION_ID)).toMatch(/already named/);
    expect(validateNodeName('api', graph, PRODUCTION_ID, 'api')).toBeNull();
  });
  it('allows the same name in another environment', () => {
    const shared = graphWithStaging(app('api'));
    expect(validateNodeName('api', shared, STAGING_ID)).toBeNull();
    expect(validateNodeName('api', shared, PRODUCTION_ID)).toMatch(/already named/);
  });
});

describe('validateVariableKey', () => {
  const node = app('api', [variable('A', '1'), variable('B', '2')]);
  it('accepts valid keys', () => {
    expect(validateVariableKey('_x1', node)).toBeNull();
  });
  it('rejects bad format', () => {
    expect(validateVariableKey('1A', node)).not.toBeNull();
    expect(validateVariableKey('A-B', node)).not.toBeNull();
    expect(validateVariableKey('', node)).not.toBeNull();
  });
  it('rejects reserved keys', () => {
    expect(validateVariableKey('HOST', node)).toMatch(/provided automatically/);
    expect(validateVariableKey('PORT', node)).toMatch(/provided automatically/);
  });
  it('rejects duplicates except at selfIndex', () => {
    expect(validateVariableKey('A', node)).toMatch(/already exists/);
    expect(validateVariableKey('A', node, 0)).toBeNull();
    expect(validateVariableKey('A', node, 1)).not.toBeNull();
  });
});

describe('uniqueName', () => {
  it('returns base when free', () => {
    expect(uniqueName('postgres', [])).toBe('postgres');
  });
  it('appends the first free suffix', () => {
    expect(uniqueName('postgres', ['postgres'])).toBe('postgres-2');
    expect(uniqueName('postgres', ['postgres', 'postgres-2'])).toBe('postgres-3');
  });
});
