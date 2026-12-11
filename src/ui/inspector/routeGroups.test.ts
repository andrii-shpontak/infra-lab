import { describe, expect, it } from 'vitest';
import { groupRoutes } from './routeGroups';

const route = (id: string, host: string, pathPrefix: string) => ({
  id,
  host,
  pathPrefix,
  targetId: `t-${id}`,
  targetPort: 3000,
});

describe('groupRoutes', () => {
  it('groups routes that share host and path, keeping first-appearance order', () => {
    const groups = groupRoutes([
      route('1', 'a.com', '/'),
      route('2', 'b.com', '/'),
      route('3', 'a.com', '/'),
      route('4', 'a.com', '/api'),
    ]);
    expect(groups.map((g) => g.map((r) => r.id))).toEqual([['1', '3'], ['2'], ['4']]);
  });

  it('returns nothing for no routes', () => {
    expect(groupRoutes([])).toEqual([]);
  });
});
