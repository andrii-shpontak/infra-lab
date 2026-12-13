export class ConfigSyntaxError extends Error {
  constructor(
    message: string,
    readonly line: number,
  ) {
    super(message);
  }
}

/** One directive with its arguments, and the block it opens when it has one. */
export interface Directive {
  words: string[];
  line: number;
  children: Directive[] | null;
}

type Format = 'caddy' | 'nginx';

interface Token {
  text: string;
  line: number;
  kind: 'word' | 'open' | 'close' | 'semi' | 'eol';
}

function tokenize(text: string, format: Format): Token[] {
  const tokens: Token[] = [];
  const nginx = format === 'nginx';
  const quotes = nginx ? `"'` : '"`';
  let line = 1;
  let i = 0;
  while (i < text.length) {
    const ch = text[i] ?? '';
    if (ch === '\n') {
      if (!nginx) tokens.push({ text: '', line, kind: 'eol' });
      line += 1;
      i += 1;
    } else if (/\s/.test(ch)) {
      i += 1;
    } else if (ch === '#') {
      while (i < text.length && text[i] !== '\n') i += 1;
    } else if (nginx && (ch === ';' || ch === '{' || ch === '}')) {
      tokens.push({ text: ch, line, kind: ch === ';' ? 'semi' : ch === '{' ? 'open' : 'close' });
      i += 1;
    } else if (quotes.includes(ch)) {
      const openedOn = line;
      let value = '';
      i += 1;
      for (;;) {
        const c = text[i];
        if (c === undefined) {
          throw new ConfigSyntaxError('this quoted string is never closed.', openedOn);
        }
        i += 1;
        if (c === ch) break;
        if (c === '\\' && text[i] !== undefined) {
          value += text[i] ?? '';
          i += 1;
          continue;
        }
        if (c === '\n') line += 1;
        value += c;
      }
      tokens.push({ text: value, line: openedOn, kind: 'word' });
    } else {
      const start = i;
      while (i < text.length) {
        const c = text[i] ?? '';
        if (/\s/.test(c)) break;
        if (nginx) {
          if (c === '$' && text[i + 1] === '{') {
            const end = text.indexOf('}', i);
            i = end === -1 ? text.length : end + 1;
            continue;
          }
          if (c === ';' || c === '{' || c === '}') break;
        }
        i += 1;
      }
      const word = text.slice(start, i);
      const kind = !nginx && word === '{' ? 'open' : !nginx && word === '}' ? 'close' : 'word';
      tokens.push({ text: word, line, kind });
    }
  }
  return tokens;
}

interface Frame {
  list: Directive[];
  openedOn: number;
}

function unclosed(stack: Frame[]): ConfigSyntaxError | null {
  const top = stack[stack.length - 1];
  return stack.length > 1 && top
    ? new ConfigSyntaxError(`the block opened here is never closed: add a "}".`, top.openedOn)
    : null;
}

function caddyDirectives(tokens: Token[]): Directive[] {
  const root: Directive[] = [];
  const stack: Frame[] = [{ list: root, openedOn: 0 }];
  let row: Token[] = [];

  const flush = (): void => {
    const first = row[0];
    if (first === undefined) return;
    const top = stack[stack.length - 1];
    const closes = row.filter((token) => token.kind === 'close');
    if (closes.length > 0) {
      if (row.length > 1) {
        throw new ConfigSyntaxError('put each closing "}" on a line of its own.', first.line);
      }
      if (stack.length === 1) {
        throw new ConfigSyntaxError('this "}" closes a block that was never opened.', first.line);
      }
      stack.pop();
    } else if (top) {
      const opens = row.findIndex((token) => token.kind === 'open');
      if (opens !== -1 && opens !== row.length - 1) {
        throw new ConfigSyntaxError('"{" must be the last thing on its line.', first.line);
      }
      const words = row.filter((token) => token.kind === 'word').map((token) => token.text);
      const directive: Directive = {
        words,
        line: first.line,
        children: opens === -1 ? null : [],
      };
      top.list.push(directive);
      if (directive.children) stack.push({ list: directive.children, openedOn: first.line });
    }
    row = [];
  };

  for (const token of tokens) {
    if (token.kind === 'eol') flush();
    else row.push(token);
  }
  flush();
  const problem = unclosed(stack);
  if (problem) throw problem;
  return root;
}

function nginxDirectives(tokens: Token[]): Directive[] {
  const root: Directive[] = [];
  const stack: Frame[] = [{ list: root, openedOn: 0 }];
  let words: string[] = [];
  let wordsLine = 0;

  for (const token of tokens) {
    const top = stack[stack.length - 1];
    if (!top) break;
    if (token.kind === 'word') {
      if (words.length === 0) wordsLine = token.line;
      words.push(token.text);
    } else if (token.kind === 'semi') {
      if (words.length === 0) throw new ConfigSyntaxError('unexpected ";".', token.line);
      top.list.push({ words, line: wordsLine, children: null });
      words = [];
    } else if (token.kind === 'open') {
      if (words.length === 0) throw new ConfigSyntaxError('unexpected "{".', token.line);
      const directive: Directive = { words, line: wordsLine, children: [] };
      top.list.push(directive);
      stack.push({ list: directive.children ?? [], openedOn: wordsLine });
      words = [];
    } else {
      if (words.length > 0) {
        throw new ConfigSyntaxError(
          `"${words.join(' ')}" must end with ";" before the closing "}".`,
          wordsLine,
        );
      }
      if (stack.length === 1) {
        throw new ConfigSyntaxError('this "}" closes a block that was never opened.', token.line);
      }
      stack.pop();
    }
  }
  if (words.length > 0) {
    throw new ConfigSyntaxError(`"${words.join(' ')}" must end with ";".`, wordsLine);
  }
  const problem = unclosed(stack);
  if (problem) throw problem;
  return root;
}

export function parseConfig(text: string, format: Format): Directive[] {
  const tokens = tokenize(text, format);
  return format === 'caddy' ? caddyDirectives(tokens) : nginxDirectives(tokens);
}
