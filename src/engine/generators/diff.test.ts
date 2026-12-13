import { describe, expect, it } from 'vitest';
import { diffLines, diffOutputs, toHunks } from './diff';
import type { GeneratedFile, GeneratorOutput } from './types';

const file = (path: string, content: string): GeneratedFile => ({
  path,
  language: 'markdown',
  content,
  spans: [],
  hostId: null,
  environmentId: null,
});
const output = (...files: GeneratedFile[]): GeneratorOutput => ({ files, notes: [] });
const numbered = (count: number): string =>
  Array.from({ length: count }, (_, i) => `line ${String(i + 1)}`).join('\n') + '\n';
const kinds = (text: string, other: string): string =>
  diffLines(text, other)
    .map((l) => ({ context: ' ', add: '+', del: '-' })[l.kind] + l.text)
    .join('|');

describe('diffLines', () => {
  it('treats an empty file as zero lines', () => {
    expect(diffLines('', '')).toEqual([]);
    expect(kinds('', 'a\nb\n')).toBe('+a|+b');
    expect(kinds('a\n', '')).toBe('-a');
  });

  it('marks an insertion, a deletion and a change in the middle', () => {
    expect(kinds('a\nb\n', 'a\nx\nb\n')).toBe(' a|+x| b');
    expect(kinds('a\nx\nb\n', 'a\nb\n')).toBe(' a|-x| b');
    expect(kinds('a\nb\nc\n', 'a\nB\nc\n')).toBe(' a|-b|+B| c');
  });

  it('numbers lines on each side', () => {
    const lines = diffLines('a\nb\n', 'a\nx\nb\n');
    expect(lines.map((l) => [l.oldLine, l.newLine])).toEqual([
      [1, 1],
      [null, 2],
      [2, 3],
    ]);
  });

  it('replaces the middle when the table would be too large', () => {
    const big = (tag: string): string =>
      ['head', ...Array.from({ length: 2100 }, (_, i) => `${tag}${String(i)}`), 'tail'].join('\n');
    const lines = diffLines(big('a'), big('b'));
    expect(lines[0]?.kind).toBe('context');
    expect(lines.filter((l) => l.kind === 'del')).toHaveLength(2100);
    expect(lines.filter((l) => l.kind === 'add')).toHaveLength(2100);
    expect(lines[lines.length - 1]?.kind).toBe('context');
  });
});

describe('toHunks', () => {
  it('keeps 3 lines of context around a change', () => {
    const after = numbered(20).replace('line 10\n', 'changed\n');
    const hunks = toHunks(diffLines(numbered(20), after));
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toMatchObject({ oldStart: 7, oldCount: 7, newStart: 7, newCount: 7 });
  });

  it('splits distant changes and merges close ones', () => {
    const far = numbered(30).replace('line 3\n', 'x\n').replace('line 25\n', 'y\n');
    expect(toHunks(diffLines(numbered(30), far))).toHaveLength(2);
    const close = numbered(30).replace('line 10\n', 'x\n').replace('line 16\n', 'y\n');
    expect(toHunks(diffLines(numbered(30), close))).toHaveLength(1);
    const apart = numbered(30).replace('line 10\n', 'x\n').replace('line 18\n', 'y\n');
    expect(toHunks(diffLines(numbered(30), apart))).toHaveLength(2);
  });
});

describe('diffOutputs', () => {
  it('reports added, removed and modified files sorted by path and skips unchanged ones', () => {
    const before = output(file('b.md', 'one\n'), file('c.md', 'same\n'), file('d.md', 'gone\n'));
    const after = output(
      file('a.md', 'new\nfile\n'),
      file('b.md', 'two\n'),
      file('c.md', 'same\n'),
    );
    const diffs = diffOutputs(before, after);
    expect(diffs.map((d) => [d.path, d.status, d.added, d.removed])).toEqual([
      ['a.md', 'added', 2, 0],
      ['b.md', 'modified', 1, 1],
      ['d.md', 'removed', 0, 1],
    ]);
  });

  it('is empty for identical outputs', () => {
    expect(diffOutputs(output(file('a', 'x')), output(file('a', 'x')))).toEqual([]);
  });
});
