import { describe, expect, it } from 'vitest';
import { parseLine, tokenize } from './parse';

describe('tokenize', () => {
  it('splits on whitespace and keeps quoted words together', () => {
    expect(tokenize(`curl -H "X-A: b c" 'http://x y'  z`)).toEqual([
      'curl',
      '-H',
      'X-A: b c',
      'http://x y',
      'z',
    ]);
  });

  it('keeps an empty quoted argument', () => {
    expect(tokenize('echo ""')).toEqual(['echo', '']);
  });

  it('returns null for an unterminated quote', () => {
    expect(tokenize('curl "oops')).toBeNull();
  });
});

describe('parseLine', () => {
  it('treats blank input as empty', () => {
    expect(parseLine('   ')).toEqual({ kind: 'empty' });
  });

  it('drops a leading sudo', () => {
    expect(parseLine('sudo ss -tlnp')).toEqual({ kind: 'command', name: 'ss', args: ['-tlnp'] });
    expect(parseLine('sudo sudo ufw status')).toEqual({
      kind: 'command',
      name: 'ufw',
      args: ['status'],
    });
  });

  it.each(['docker ps | grep api', 'curl x > out', 'a && b', 'a ; b'])(
    'rejects shell syntax: %s',
    (line) => {
      expect(parseLine(line).kind).toBe('unsupported');
    },
  );

  it('does not mistake a quoted pipe for syntax', () => {
    expect(parseLine("dig '|'").kind).toBe('command');
  });
});
