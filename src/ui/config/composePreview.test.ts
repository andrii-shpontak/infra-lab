import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../../engine/counterRandom';
import { createEmptyProject } from '../../engine';
import { first } from '../../engine/testing';
import { previewImport } from './composePreview';

const compose = `services:
  api:
    build: .
    environment:
      DB: postgres://db:5432/app
  db:
    image: postgres:16
  cache:
    image: redis:7
    depends_on: [db]
`;

describe('previewImport', () => {
  const project = createEmptyProject('p', createCounterRandom(), new Date());
  const environmentId = first(project.graph.environments).id;

  it('lists the services with kind and detail, plus the notes, without touching the graph', () => {
    const before = JSON.stringify(project.graph);
    const preview = previewImport(project.graph, compose, environmentId, null);
    if ('error' in preview) throw new Error(preview.error);
    expect(preview.services.map((s) => `${s.name}:${s.kind}:${s.detail}`)).toEqual([
      'api:app:build from .',
      'db:database:postgres 16',
      'cache:database:redis 7',
    ]);
    expect(preview.notes.some((n) => n.includes('depends_on'))).toBe(true);
    expect(JSON.stringify(project.graph)).toBe(before);
  });

  it('reports an invalid file', () => {
    expect(previewImport(project.graph, 'services: nope', environmentId, null)).toHaveProperty(
      'error',
    );
  });
});
