import { describe, expect, it } from 'vitest';
import { PROJECT_TEMPLATES } from '../../content/templates';
import { createCounterRandom } from '../../engine/counterRandom';
import { generateProject, type GeneratedFile } from '../../engine';
import { first } from '../../engine/testing';
import {
  buildTree,
  defaultFilePath,
  fileForSelection,
  maskDotenv,
  spanAtLine,
  spansOf,
} from './files';

const fullstack = first(PROJECT_TEMPLATES.filter((t) => t.id === 'fullstack')).build(
  createCounterRandom(),
  new Date('2026-01-01T00:00:00.000Z'),
);
const { files } = generateProject(fullstack);
const api = first(fullstack.graph.nodes.filter((n) => n.name === 'api'));
const selection = { type: 'service', id: api.id } as const;

function fileAt(path: string): GeneratedFile {
  return first(files.filter((f) => f.path === path));
}

describe('buildTree', () => {
  it('nests folders, lists folders before files and keeps every path', () => {
    const tree = buildTree([
      { path: 'README.md' },
      { path: 'servers/a/docker-compose.yml' },
      { path: 'servers/a/.env' },
      { path: '.gitignore' },
    ]);
    expect(tree.map((e) => `${e.kind}:${e.name}`)).toEqual([
      'folder:servers',
      'file:.gitignore',
      'file:README.md',
    ]);
    const servers = first(tree);
    if (servers.kind !== 'folder') throw new Error('expected a folder');
    const a = first(servers.children);
    expect(a.kind === 'folder' && a.children.map((c) => c.path)).toEqual([
      'servers/a/.env',
      'servers/a/docker-compose.yml',
    ]);
  });
});

describe('spans', () => {
  it('finds the spans of the selected service and none for other ids', () => {
    const compose = fileAt('servers/app-1/production/docker-compose.yml');
    expect(spansOf(compose, selection)).toHaveLength(1);
    expect(spansOf(compose, { type: 'service', id: 'nope' })).toHaveLength(0);
    expect(spansOf(compose, null)).toHaveLength(0);
  });

  it('maps a line to the span that contains it', () => {
    const compose = fileAt('servers/app-1/production/docker-compose.yml');
    const span = first(spansOf(compose, selection));
    expect(spanAtLine(compose, span.from)?.at).toEqual(span.at);
    expect(spanAtLine(compose, span.to)?.at).toEqual(span.at);
    expect(spanAtLine(compose, 1)).toBeUndefined();
  });

  it('prefers the narrowest of overlapping spans', () => {
    const file: GeneratedFile = {
      ...fileAt('README.md'),
      spans: [
        { at: { type: 'service', id: 'outer' }, from: 1, to: 10 },
        { at: { type: 'service', id: 'inner' }, from: 4, to: 5 },
      ],
    };
    expect(spanAtLine(file, 4)?.at.id).toBe('inner');
    expect(spanAtLine(file, 8)?.at.id).toBe('outer');
  });
});

describe('fileForSelection', () => {
  const compose = 'servers/app-1/production/docker-compose.yml';

  it('does nothing without a selection or when no file mentions it', () => {
    expect(fileForSelection(files, compose, null)).toBeNull();
    expect(fileForSelection(files, compose, { type: 'service', id: 'nope' })).toBeNull();
  });

  it('stays on the current file when it already highlights the selection', () => {
    const caddy = 'servers/app-1/production/caddy/Caddyfile';
    expect(fileForSelection(files, caddy, selection)).toBe(caddy);
  });

  it('prefers compose, then proxy config, then .env', () => {
    expect(fileForSelection(files, 'README.md', selection)).toBe(compose);
    const withoutCompose = files.filter((f) => !f.path.includes('docker-compose'));
    expect(fileForSelection(withoutCompose, 'README.md', selection)).toBe(
      'servers/app-1/production/caddy/Caddyfile',
    );
    const onlyEnv = files.filter((f) => f.path.endsWith('.env'));
    expect(fileForSelection(onlyEnv, null, selection)).toBe('servers/app-1/production/.env');
  });

  it('opens the compose file by default', () => {
    expect(defaultFilePath(files)).toBe(compose);
    expect(defaultFilePath([])).toBeNull();
  });
});

describe('maskDotenv', () => {
  it('hides values and keeps keys and comments', () => {
    expect(maskDotenv('# note=1\nA=secret\nB=\nplain', '***')).toBe(
      '# note=1\nA=***\nB=***\nplain',
    );
  });
});
