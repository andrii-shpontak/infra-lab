import { describe, expect, it } from 'vitest';
import { STAGING_ID, app, graphOf, graphWithStaging, inEnvironment } from '../testing';
import { PRODUCTION_ID } from '../testing';
import {
  environmentOf,
  findNodeByName,
  nodeLabel,
  nodesIn,
  validateEnvironmentName,
} from './helpers';

describe('environment helpers', () => {
  const production = app('api');
  const staging = inEnvironment(app('api'), STAGING_ID, 'staging-api');
  const graph = graphWithStaging(production, staging, app('worker'));

  it('nodesIn lists the services of one environment', () => {
    expect(nodesIn(graph, STAGING_ID)).toEqual([staging]);
    expect(nodesIn(graph, PRODUCTION_ID).map((n) => n.name)).toEqual(['api', 'worker']);
  });

  it('findNodeByName looks only inside the environment', () => {
    expect(findNodeByName(graph, STAGING_ID, 'api')).toBe(staging);
    expect(findNodeByName(graph, PRODUCTION_ID, 'api')).toBe(production);
    expect(findNodeByName(graph, STAGING_ID, 'worker')).toBeUndefined();
  });

  it('environmentOf finds the environment of a node', () => {
    expect(environmentOf(graph, staging)?.name).toBe('staging');
  });

  it('nodeLabel adds the environment only when the project has several', () => {
    expect(nodeLabel(graph, staging)).toBe('staging/api');
    expect(nodeLabel(graphOf(production), production)).toBe('api');
  });

  it('validateEnvironmentName checks the pattern and uniqueness', () => {
    expect(validateEnvironmentName('qa', graph)).toBeNull();
    expect(validateEnvironmentName('Qa', graph)).toMatch(/Name must be/);
    expect(validateEnvironmentName('staging', graph)).toBe(
      'Another environment is already named "staging".',
    );
    expect(validateEnvironmentName('staging', graph, STAGING_ID)).toBeNull();
  });
});
