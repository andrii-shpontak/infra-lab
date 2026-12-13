import type { GeneratedFile, GeneratorOutput } from './types';

export type DiffLineKind = 'context' | 'add' | 'del';

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  /** 1-based; `null` for added lines. */
  oldLine: number | null;
  /** 1-based; `null` for removed lines. */
  newLine: number | null;
}

export interface DiffHunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: DiffLine[];
}

export type FileDiffStatus = 'added' | 'removed' | 'modified';

export interface FileDiff {
  path: string;
  status: FileDiffStatus;
  added: number;
  removed: number;
  hunks: DiffHunk[];
}

export const CONTEXT_LINES = 3;

/** Past this many cells the LCS table gets too big, so the changed middle is just swapped out. */
const MAX_CELLS = 4_000_000;

function splitLines(text: string): string[] {
  if (text === '') return [];
  return (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n');
}

type Op = { kind: DiffLineKind; text: string };

function middleOps(before: string[], after: string[]): Op[] {
  const n = before.length;
  const m = after.length;
  if (n === 0 || m === 0 || n * m > MAX_CELLS) {
    return [
      ...before.map((text): Op => ({ kind: 'del', text })),
      ...after.map((text): Op => ({ kind: 'add', text })),
    ];
  }
  // lcs[i][j] is the LCS length of before[i..] and after[j..].
  const width = m + 1;
  const lcs = new Int32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * width + j] =
        before[i] === after[j]
          ? (lcs[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(lcs[(i + 1) * width + j] ?? 0, lcs[i * width + j + 1] ?? 0);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const a = before[i] ?? '';
    const b = after[j] ?? '';
    if (a === b) {
      ops.push({ kind: 'context', text: a });
      i++;
      j++;
    } else if ((lcs[(i + 1) * width + j] ?? 0) >= (lcs[i * width + j + 1] ?? 0)) {
      ops.push({ kind: 'del', text: a });
      i++;
    } else {
      ops.push({ kind: 'add', text: b });
      j++;
    }
  }
  for (; i < n; i++) ops.push({ kind: 'del', text: before[i] ?? '' });
  for (; j < m; j++) ops.push({ kind: 'add', text: after[j] ?? '' });
  return ops;
}

/** Whole-file line diff with line numbers on both sides; unchanged lines are `context`. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = splitLines(before);
  const b = splitLines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  ) {
    end++;
  }
  const ops: Op[] = [
    ...a.slice(0, start).map((text): Op => ({ kind: 'context', text })),
    ...middleOps(a.slice(start, a.length - end), b.slice(start, b.length - end)),
    ...a.slice(a.length - end).map((text): Op => ({ kind: 'context', text })),
  ];
  let oldLine = 0;
  let newLine = 0;
  return ops.map(({ kind, text }) => {
    if (kind !== 'add') oldLine++;
    if (kind !== 'del') newLine++;
    return {
      kind,
      text,
      oldLine: kind === 'add' ? null : oldLine,
      newLine: kind === 'del' ? null : newLine,
    };
  });
}

/** Groups changed lines with `context` unchanged lines around them; runs closer than that merge. */
export function toHunks(lines: DiffLine[], context: number = CONTEXT_LINES): DiffHunk[] {
  const ranges: { from: number; to: number }[] = [];
  lines.forEach((line, index) => {
    if (line.kind === 'context') return;
    const from = Math.max(0, index - context);
    const to = Math.min(lines.length, index + context + 1);
    const last = ranges[ranges.length - 1];
    if (last && from <= last.to) last.to = to;
    else ranges.push({ from, to });
  });
  return ranges.map(({ from, to }) => {
    const slice = lines.slice(from, to);
    const olds = slice.flatMap((l) => (l.oldLine === null ? [] : [l.oldLine]));
    const news = slice.flatMap((l) => (l.newLine === null ? [] : [l.newLine]));
    return {
      oldStart: olds[0] ?? 0,
      oldCount: olds.length,
      newStart: news[0] ?? 0,
      newCount: news.length,
      lines: slice,
    };
  });
}

function fileDiff(
  path: string,
  before: GeneratedFile | undefined,
  after: GeneratedFile | undefined,
) {
  if (before?.content === after?.content) return null;
  const lines = diffLines(before?.content ?? '', after?.content ?? '');
  const added = lines.filter((l) => l.kind === 'add').length;
  const removed = lines.filter((l) => l.kind === 'del').length;
  if (added + removed === 0) return null;
  const status: FileDiffStatus =
    before === undefined ? 'added' : after === undefined ? 'removed' : 'modified';
  return {
    path,
    status,
    added,
    removed,
    hunks: toHunks(lines),
  } satisfies FileDiff;
}

/** Changed files only, sorted by path. */
export function diffOutputs(before: GeneratorOutput, after: GeneratorOutput): FileDiff[] {
  const olds = new Map(before.files.map((f) => [f.path, f]));
  const news = new Map(after.files.map((f) => [f.path, f]));
  const paths = [...new Set([...olds.keys(), ...news.keys()])].sort();
  return paths.flatMap((path) => {
    const diff = fileDiff(path, olds.get(path), news.get(path));
    return diff ? [diff] : [];
  });
}
