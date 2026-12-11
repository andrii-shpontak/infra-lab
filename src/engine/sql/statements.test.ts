import { describe, expect, it } from 'vitest';
import { splitStatements } from './statements';

describe('splitStatements', () => {
  it('splits on semicolons and trims', () => {
    expect(splitStatements('select 1; select 2;\n select 3')).toEqual([
      'select 1',
      'select 2',
      'select 3',
    ]);
  });

  it('ignores semicolons in strings, identifiers, comments and dollar quotes', () => {
    const script = [
      "select 'a;b', 'it''s; fine';",
      'select "we;ird" from t;',
      '-- a; comment',
      'select 1; /* x; y */ select 2;',
      'do $body$ begin perform 1; end $body$;',
    ].join('\n');
    expect(splitStatements(script)).toEqual([
      "select 'a;b', 'it''s; fine'",
      'select "we;ird" from t',
      '-- a; comment\nselect 1',
      '/* x; y */ select 2',
      'do $body$ begin perform 1; end $body$',
    ]);
  });

  it('drops chunks that hold only comments or whitespace', () => {
    expect(splitStatements('-- nothing\n;;  ;/* x */')).toEqual([]);
    expect(splitStatements('')).toEqual([]);
  });

  it('keeps an unterminated string as one statement instead of looping', () => {
    expect(splitStatements("select 'oops; select 2")).toEqual(["select 'oops; select 2"]);
  });
});
