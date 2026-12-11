export type ParsedLine =
  | { kind: 'empty' }
  | { kind: 'command'; name: string; args: string[] }
  | { kind: 'unsupported'; reason: string };

const SHELL_SYNTAX = /^(\||\|\||&&|;|>|>>|<|2>&1|&)$/;

interface Word {
  text: string;
  quoted: boolean;
}

/** Splits like a shell would: whitespace separates words, quotes group them. */
function scan(line: string): Word[] | null {
  const words: Word[] = [];
  let current = '';
  let started = false;
  let quoted = false;
  let quote: '"' | "'" | null = null;
  const flush = (): void => {
    if (started || current !== '') words.push({ text: current, quoted });
    current = '';
    started = false;
    quoted = false;
  };
  for (const char of line) {
    if (quote !== null) {
      if (char === quote) quote = null;
      else current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
      quoted = true;
    } else if (/\s/.test(char)) {
      flush();
    } else {
      current += char;
    }
  }
  if (quote !== null) return null;
  flush();
  return words;
}

export function tokenize(line: string): string[] | null {
  return scan(line)?.map((word) => word.text) ?? null;
}

export function parseLine(line: string): ParsedLine {
  const scanned = scan(line);
  if (scanned === null) return { kind: 'unsupported', reason: 'unterminated quote' };
  if (scanned.some((word) => !word.quoted && SHELL_SYNTAX.test(word.text))) {
    return {
      kind: 'unsupported',
      reason:
        'pipes, redirects and command chaining are not supported here: run one command at a time',
    };
  }
  const words = scanned.map((word) => word.text);
  // The simulated shell is root already, so sudo changes nothing.
  while (words[0] === 'sudo') words.shift();
  const [name, ...args] = words;
  return name === undefined ? { kind: 'empty' } : { kind: 'command', name, args };
}
