import type { FileLanguage } from '../../engine';

export type TokenKind =
  'plain' | 'comment' | 'key' | 'string' | 'interpolation' | 'keyword' | 'number' | 'literal';

export interface Token {
  text: string;
  kind: TokenKind;
}

const STRING = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g;
const YAML_KEY = /^(\s*(?:-\s+)?)([^\s:#"'][^:]*:)(?=\s|$)/;
const DOTENV_KEY = /^([A-Za-z_]\w*)(?==)/;

function commentStart(line: string): number {
  let quote: string | null = null;
  for (let index = 0; index < line.length; index += 1) {
    const char = line.charAt(index);
    if (quote !== null) {
      if (char === quote && line.charAt(index - 1) !== '\\') quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '#' && (index === 0 || /\s/.test(line.charAt(index - 1)))) {
      return index;
    }
  }
  return -1;
}

function withStrings(text: string): Token[] {
  const tokens: Token[] = [];
  let last = 0;
  for (const match of text.matchAll(STRING)) {
    if (match.index > last) tokens.push({ text: text.slice(last, match.index), kind: 'plain' });
    tokens.push({ text: match[0], kind: 'string' });
    last = match.index + match[0].length;
  }
  if (last < text.length) tokens.push({ text: text.slice(last), kind: 'plain' });
  return tokens;
}

const HCL_BLOCKS = new Set([
  'resource',
  'data',
  'variable',
  'output',
  'provider',
  'terraform',
  'locals',
  'module',
]);
const HCL_LITERALS = new Set(['true', 'false', 'null']);
const HCL_TOKEN = /"(?:[^"\\]|\\.)*"|[A-Za-z_][\w-]*|\d+(?:\.\d+)?/g;

/** Index of a `#` or `//` outside a double-quoted string, or -1. */
function hclCommentStart(line: string): number {
  let inString = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line.charAt(index);
    if (inString) {
      if (char === '\\') index += 1;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
    } else if (char === '#' || (char === '/' && line.charAt(index + 1) === '/')) {
      return index;
    }
  }
  return -1;
}

/** A quoted string with its `${...}` interpolations split out; `$${` is an escaped literal. */
function hclString(text: string): Token[] {
  const tokens: Token[] = [];
  let start = 0;
  let index = 0;
  while (index < text.length) {
    if (text.startsWith('${', index) && text.charAt(index - 1) !== '$') {
      let depth = 0;
      let end = index + 1;
      for (; end < text.length; end += 1) {
        const char = text.charAt(end);
        if (char === '{') depth += 1;
        else if (char === '}') {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      if (depth === 0 && end < text.length) {
        if (index > start) tokens.push({ text: text.slice(start, index), kind: 'string' });
        tokens.push({ text: text.slice(index, end + 1), kind: 'interpolation' });
        start = end + 1;
        index = end + 1;
        continue;
      }
    }
    index += 1;
  }
  if (start < text.length) tokens.push({ text: text.slice(start), kind: 'string' });
  return tokens;
}

function hclCode(code: string): Token[] {
  const tokens: Token[] = [];
  let last = 0;
  for (const match of code.matchAll(HCL_TOKEN)) {
    const [word] = match;
    if (match.index > last) tokens.push({ text: code.slice(last, match.index), kind: 'plain' });
    last = match.index + word.length;
    if (word.startsWith('"')) {
      tokens.push(...hclString(word));
      continue;
    }
    const before = code.slice(0, match.index).trim();
    const after = code.slice(last).trimStart();
    if (/^\d/.test(word)) tokens.push({ text: word, kind: 'number' });
    else if (HCL_LITERALS.has(word)) tokens.push({ text: word, kind: 'literal' });
    else if (before === '' && HCL_BLOCKS.has(word) && !/^[=.]/.test(after)) {
      tokens.push({ text: word, kind: 'keyword' });
    } else tokens.push({ text: word, kind: 'plain' });
  }
  if (last < code.length) tokens.push({ text: code.slice(last), kind: 'plain' });
  return tokens;
}

function tokenizeHcl(line: string): Token[] {
  const cut = hclCommentStart(line);
  const tokens = hclCode(cut === -1 ? line : line.slice(0, cut));
  if (cut !== -1) tokens.push({ text: line.slice(cut), kind: 'comment' });
  return tokens;
}

/** Splits one line into tinted pieces; a rough tint, not a parser. */
export function tokenizeLine(line: string, language: FileLanguage): Token[] {
  if (language === 'terraform') return tokenizeHcl(line);
  if (language === 'markdown') {
    return [{ text: line, kind: line.startsWith('#') ? 'key' : 'plain' }];
  }
  const cut = commentStart(line);
  const code = cut === -1 ? line : line.slice(0, cut);
  const tokens: Token[] = [];
  let rest = code;
  const key =
    language === 'yaml'
      ? YAML_KEY.exec(code)
      : language === 'dotenv'
        ? DOTENV_KEY.exec(code)
        : null;
  if (key) {
    const lead = language === 'yaml' ? (key[1] ?? '') : '';
    const name = language === 'yaml' ? (key[2] ?? '') : (key[1] ?? '');
    if (lead !== '') tokens.push({ text: lead, kind: 'plain' });
    tokens.push({ text: name, kind: 'key' });
    rest = code.slice(lead.length + name.length);
  }
  if (rest !== '') tokens.push(...withStrings(rest));
  if (cut !== -1) tokens.push({ text: line.slice(cut), kind: 'comment' });
  return tokens;
}

/**
 * Tokens for a whole file. Markdown needs the context of earlier lines: the generated cloud
 * docs carry fenced shell scripts, which read better tinted as shell than as prose.
 */
export function tokenizeFile(lines: readonly string[], language: FileLanguage): Token[][] {
  if (language !== 'markdown') return lines.map((line) => tokenizeLine(line, language));
  let inFence = false;
  return lines.map((line) => {
    if (line.startsWith('```')) {
      inFence = !inFence;
      return [{ text: line, kind: 'comment' }];
    }
    return tokenizeLine(line, inFence ? 'shell' : 'markdown');
  });
}
