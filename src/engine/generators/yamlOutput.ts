import { Scalar, stringify, YAMLSeq } from 'yaml';
import type { TraceLocation } from '../reachability/types';
import type { LineSpan } from './types';

export function quoted(text: string): Scalar {
  const node = new Scalar(text);
  node.type = Scalar.QUOTE_DOUBLE;
  return node;
}

export function flowSeq(items: string[]): YAMLSeq {
  const seq = new YAMLSeq();
  seq.flow = true;
  seq.items = items.map(quoted);
  return seq;
}

/** A sequence that replaces the one from the base compose file instead of merging with it. */
export function overrideSeq(items: Scalar[]): YAMLSeq {
  const seq = new YAMLSeq();
  seq.tag = '!override';
  seq.items = items;
  return seq;
}

/** `!reset null` removes the key that the base compose file defines. */
export function reset(): Scalar {
  const node = new Scalar(null);
  node.tag = '!reset';
  return node;
}

export function yamlLines(value: unknown): string[] {
  return stringify(value, { lineWidth: 0, indent: 2 }).trimEnd().split('\n');
}

const indentOf = (line: string): number => line.length - line.trimStart().length;

/**
 * Line ranges of the mapping entries directly under `parentLine` (an index
 * into `lines`), in order. Ranges are 0-based and inclusive.
 */
export function childBlocks(lines: string[], parentLine: number): { from: number; to: number }[] {
  const parentIndent = indentOf(lines[parentLine] ?? '');
  const blocks: { from: number; to: number }[] = [];
  let childIndent = -1;
  for (let i = parentLine + 1; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (line.trim() === '') continue;
    const indent = indentOf(line);
    if (indent <= parentIndent) break;
    if (childIndent === -1) childIndent = indent;
    if (indent === childIndent && !line.trimStart().startsWith('#')) {
      blocks.push({ from: i, to: i });
    } else if (blocks.length > 0) {
      const last = blocks[blocks.length - 1];
      if (last) last.to = i;
    }
  }
  return blocks;
}

/**
 * Spans for the entries under `parentLine`, matched to `locations` by order:
 * YAML keeps the insertion order of the object that was serialized.
 */
export function entrySpans(
  lines: string[],
  parentLine: number,
  locations: (TraceLocation | null)[],
  lineOffset: number,
): LineSpan[] {
  const blocks = childBlocks(lines, parentLine);
  const spans: LineSpan[] = [];
  blocks.forEach((block, index) => {
    const at = locations[index];
    if (at) spans.push({ at, from: block.from + 1 + lineOffset, to: block.to + 1 + lineOffset });
  });
  return spans;
}
