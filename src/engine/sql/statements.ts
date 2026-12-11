/**
 * Splits a script into statements on top-level semicolons. PGlite runs a
 * multi-statement string as one implicit transaction, so a failing last
 * statement would roll back everything before it; running them one by one
 * keeps the earlier steps, like psql does.
 */
export function splitStatements(script: string): string[] {
  const statements: string[] = [];
  let current = '';
  let index = 0;

  const copyUntil = (end: string): void => {
    const close = script.indexOf(end, index);
    const stop = close === -1 ? script.length : close + end.length;
    current += script.slice(index, stop);
    index = stop;
  };

  while (index < script.length) {
    const char = script.charAt(index);
    const next = script.charAt(index + 1);
    if (char === "'" || char === '"') {
      current += char;
      index += 1;
      // A doubled quote is an escaped quote and keeps the literal open.
      for (;;) {
        const close = script.indexOf(char, index);
        if (close === -1) {
          current += script.slice(index);
          index = script.length;
          break;
        }
        current += script.slice(index, close + 1);
        index = close + 1;
        if (script.charAt(index) !== char) break;
        current += char;
        index += 1;
      }
    } else if (char === '-' && next === '-') {
      const newline = script.indexOf('\n', index);
      const stop = newline === -1 ? script.length : newline;
      current += script.slice(index, stop);
      index = stop;
    } else if (char === '/' && next === '*') {
      copyUntil('*/');
    } else if (char === '$') {
      const tag = /^\$[A-Za-z_]*\$/.exec(script.slice(index))?.[0];
      if (tag === undefined) {
        current += char;
        index += 1;
      } else {
        current += tag;
        index += tag.length;
        copyUntil(tag);
      }
    } else if (char === ';') {
      statements.push(current);
      current = '';
      index += 1;
    } else {
      current += char;
      index += 1;
    }
  }
  statements.push(current);
  return statements.map((statement) => statement.trim()).filter(hasCode);
}

/** A chunk of only whitespace and comments is not a statement. */
function hasCode(statement: string): boolean {
  return (
    statement
      .replace(/--[^\n]*/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .trim() !== ''
  );
}
