import { describe, expect, it } from 'vitest';
import { parseReferences } from './references';

describe('parseReferences', () => {
  it('parses a local reference', () => {
    expect(parseReferences('x${{KEY}}y')).toEqual([
      { nodeName: null, key: 'KEY', raw: '${{KEY}}', start: 1, end: 9 },
    ]);
  });
  it('parses a cross-node reference', () => {
    const [ref] = parseReferences('${{postgres.DATABASE_URL}}');
    expect(ref).toMatchObject({ nodeName: 'postgres', key: 'DATABASE_URL', start: 0, end: 26 });
  });
  it('allows spaces inside the braces', () => {
    const [ref] = parseReferences('${{ api.PORT }}');
    expect(ref).toMatchObject({ nodeName: 'api', key: 'PORT', raw: '${{ api.PORT }}' });
  });
  it('finds several references in order', () => {
    expect(parseReferences('${{A}}:${{db.B}}').map((r) => r.key)).toEqual(['A', 'B']);
  });
  it('ignores malformed references', () => {
    expect(parseReferences('${{}} ${{a.b.c}} ${{1A}} ${ {A}} ${{ a. B }}')).toEqual([]);
  });
});
