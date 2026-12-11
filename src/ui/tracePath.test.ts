import { describe, expect, it } from 'vitest';
import type { TraceHop, TraceResult } from '../engine';
import { INTERNET_KEY, linkKey, pathHighlight } from './tracePath';

const hop = (at: TraceHop['at'], status: TraceHop['status'] = 'pass'): TraceHop => ({
  layer: 'client',
  status,
  title: '',
  detail: '',
  fix: null,
  docsUrl: null,
  at,
});

const resultOf = (source: TraceResult['request']['source'], hops: TraceHop[]): TraceResult => ({
  request: { source, target: 'https://x.test' },
  target: null,
  hops,
  outcome: { kind: 'blocked', symptom: '' },
});

describe('pathHighlight', () => {
  it('prepends Internet for internet sources and merges repeated locations', () => {
    const result = resultOf({ kind: 'internet' }, [
      hop({ type: 'dnsZone', id: 'z' }),
      hop({ type: 'host', id: 'h' }),
      hop({ type: 'host', id: 'h' }, 'fail'),
      hop(null),
    ]);
    const highlight = pathHighlight(result, true);
    expect(highlight?.statuses.get('host:h')).toBe('fail');
    expect(highlight?.statuses.get(INTERNET_KEY)).toBe('pass');
    expect([...(highlight?.links.keys() ?? [])]).toEqual([
      linkKey(INTERNET_KEY, 'zone:z'),
      linkKey('zone:z', 'host:h'),
    ]);
    expect(highlight?.links.get(linkKey('zone:z', 'host:h'))).toBe('fail');
  });

  it('does not add Internet for service sources or in the services view', () => {
    const service = resultOf({ kind: 'service', nodeId: 'a' }, [
      hop({ type: 'service', id: 'a' }),
      hop({ type: 'service', id: 'b' }, 'warn'),
    ]);
    expect(pathHighlight(service, true)?.statuses.has(INTERNET_KEY)).toBe(false);
    const internet = resultOf({ kind: 'internet' }, [hop({ type: 'service', id: 'a' })]);
    expect(pathHighlight(internet, false)?.statuses.has(INTERNET_KEY)).toBe(false);
  });

  it('returns null when no hop has a location', () => {
    expect(
      pathHighlight(resultOf({ kind: 'service', nodeId: 'a' }, [hop(null)]), false),
    ).toBeNull();
  });
});
