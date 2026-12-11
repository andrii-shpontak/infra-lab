import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../engine/counterRandom';
import { createEmptyProject, type Environment } from '../engine';
import { resolveEnvironment } from './environment';

describe('resolveEnvironment', () => {
  const project = createEmptyProject('p', createCounterRandom(), new Date(0));
  const staging: Environment = { id: 'env-staging', name: 'staging', tier: 'staging' };
  const graph = { ...project.graph, environments: [...project.graph.environments, staging] };

  it('returns the stored environment when it exists', () => {
    expect(resolveEnvironment(graph, 'env-staging')).toBe(staging);
  });

  it('falls back to the first environment for an unknown or missing id', () => {
    expect(resolveEnvironment(graph, 'gone')?.id).toBe(graph.environments[0]?.id);
    expect(resolveEnvironment(graph, null)?.id).toBe(graph.environments[0]?.id);
  });

  it('returns null without a project', () => {
    expect(resolveEnvironment(undefined, null)).toBeNull();
  });
});
