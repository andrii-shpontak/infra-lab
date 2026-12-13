import { describe, expect, it } from 'vitest';
import type { TraceHop, TraceResult } from '../engine';
import { INTERNET_KEY, linkKey, neutralHighlight, packetSteps, pathHighlight } from './tracePath';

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

describe('packetSteps', () => {
  const withLayer = (
    layer: TraceHop['layer'],
    at: TraceHop['at'],
    status: TraceHop['status'] = 'pass',
  ): TraceHop => ({
    ...hop(at, status),
    layer,
  });

  it('starts at Internet, merges neighbours in one place and takes the worst status', () => {
    const result = resultOf({ kind: 'internet' }, [
      withLayer('dns', { type: 'dnsZone', id: 'z' }),
      withLayer('cloud-firewall', { type: 'host', id: 'h' }),
      withLayer('host-firewall', { type: 'host', id: 'h' }, 'fail'),
      withLayer('listener', { type: 'host', id: 'h' }),
    ]);
    expect(packetSteps(result, true)).toEqual([
      { key: INTERNET_KEY, status: 'pass', layers: [] },
      { key: 'zone:z', status: 'pass', layers: ['dns'] },
      { key: 'host:h', status: 'fail', layers: ['cloud-firewall', 'host-firewall', 'listener'] },
    ]);
  });

  it('attaches hops without a place to the previous stop', () => {
    const result = resultOf({ kind: 'laptop', ip: '1.1.1.1' }, [
      withLayer('client', null),
      withLayer('routing', { type: 'host', id: 'h' }),
      withLayer('proxy', null, 'warn'),
    ]);
    expect(packetSteps(result, true)).toEqual([
      { key: INTERNET_KEY, status: 'pass', layers: ['client'] },
      { key: 'host:h', status: 'warn', layers: ['routing', 'proxy'] },
    ]);
  });

  it('has no Internet stop for service sources or without the Internet node', () => {
    const hops = [withLayer('container', { type: 'service', id: 's' })];
    expect(packetSteps(resultOf({ kind: 'service', nodeId: 'a' }, hops), true)).toHaveLength(1);
    expect(packetSteps(resultOf({ kind: 'internet' }, hops), false)).toHaveLength(1);
    expect(packetSteps(resultOf({ kind: 'internet' }, []), false)).toEqual([]);
  });
});

describe('neutralHighlight', () => {
  it('keeps the path and drops every status', () => {
    const result = resultOf({ kind: 'internet' }, [
      hop({ type: 'host', id: 'a' }),
      hop({ type: 'host', id: 'b' }, 'fail'),
    ]);
    const highlight = pathHighlight(result, false);
    if (!highlight) throw new Error('path expected');
    const neutral = neutralHighlight(highlight);
    expect([...neutral.statuses.keys()]).toEqual([...highlight.statuses.keys()]);
    expect([...neutral.statuses.values()]).toEqual(['neutral', 'neutral']);
    expect([...neutral.links.values()]).toEqual(['neutral']);
  });
});
