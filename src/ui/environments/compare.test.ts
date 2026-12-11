import { describe, expect, it } from 'vitest';
import type { EnvChange, Environment } from '../../engine';
import { defaultPair, groupByService, recommendedIds } from './compare';

const prod: Environment = { id: 'p', name: 'production', tier: 'production' };
const stage: Environment = { id: 's', name: 'staging', tier: 'staging' };
const dev: Environment = { id: 'd', name: 'development', tier: 'development' };

const change = (over: Partial<EnvChange>): EnvChange => ({
  id: 'api',
  nodeName: 'api',
  kind: 'add-node',
  field: null,
  label: 'x',
  sourceValue: null,
  targetValue: null,
  secret: false,
  promotable: true,
  recommended: true,
  note: null,
  ...over,
});

describe('defaultPair', () => {
  it('promotes the active environment into production', () => {
    expect(defaultPair([prod, stage, dev], 's')).toEqual({ fromId: 's', toId: 'p' });
  });

  it('picks another environment when production is active', () => {
    expect(defaultPair([prod, stage, dev], 'p')).toEqual({ fromId: 'p', toId: 's' });
  });

  it('has no pair with a single environment', () => {
    expect(defaultPair([prod], 'p')).toBeNull();
  });
});

describe('recommendedIds and groupByService', () => {
  const changes = [
    change({ id: 'api' }),
    change({ id: 'api:replicas', recommended: false }),
    change({ id: 'db:placement', nodeName: 'db', promotable: false, recommended: false }),
    change({ id: 'db:version', nodeName: 'db' }),
  ];

  it('selects only promotable recommended changes', () => {
    expect(recommendedIds({ sourceId: 's', targetId: 'p', changes })).toEqual(
      new Set(['api', 'db:version']),
    );
  });

  it('groups changes by service in order', () => {
    expect(groupByService(changes).map(([name, list]) => [name, list.length])).toEqual([
      ['api', 2],
      ['db', 2],
    ]);
  });
});
