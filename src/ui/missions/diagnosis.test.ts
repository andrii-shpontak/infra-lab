import { describe, expect, it } from 'vitest';
import type { InfraGraph, TraceHop, TraceResult } from '../../engine';
import {
  applyGuess,
  classifyGuess,
  failureKey,
  guessLayers,
  initialDiagnosis,
  isDiagnosed,
  isRevealed,
  parseBestScores,
  parseDiagnosis,
  scoreBreakdown,
  scoreOf,
  withBestScore,
} from './diagnosis';

const hop = (patch: Partial<TraceHop>): TraceHop => ({
  layer: 'dns',
  status: 'pass',
  title: 'ok',
  detail: '',
  fix: null,
  docsUrl: null,
  at: null,
  ...patch,
});

const hops: TraceHop[] = [
  hop({ layer: 'dns' }),
  hop({ layer: 'proxy', status: 'warn' }),
  hop({
    layer: 'cloud-firewall',
    status: 'fail',
    title: 'Blocked 443',
    at: { type: 'host', id: 'web-1' },
  }),
  hop({ layer: 'listener', status: 'fail', title: 'Nothing listens' }),
];

const result = (outcome: TraceResult['outcome']): TraceResult => ({
  request: { source: { kind: 'internet' }, target: 'x' },
  target: null,
  hops,
  outcome,
});

describe('failureKey', () => {
  it('uses the first failing hop', () => {
    expect(failureKey(result({ kind: 'blocked', symptom: 's' }))).toBe(
      'cloud-firewall|host:web-1|Blocked 443',
    );
  });

  it('uses none for a hop without a place', () => {
    const r = {
      ...result({ kind: 'blocked', symptom: 's' }),
      hops: [hop({ status: 'fail', title: 't' })],
    };
    expect(failureKey(r)).toBe('dns|none|t');
  });

  it('is null for traces that are not blocked', () => {
    expect(failureKey(result({ kind: 'reached', target: { type: 'host', id: 'h' } }))).toBeNull();
  });
});

describe('classifyGuess', () => {
  it('tells the failing, passing and unreached layers apart', () => {
    expect(classifyGuess(hops, 'cloud-firewall')).toEqual({ kind: 'correct' });
    expect(classifyGuess(hops, 'dns')).toEqual({ kind: 'passes', titles: ['ok'] });
    expect(classifyGuess(hops, 'proxy')).toEqual({ kind: 'passes', titles: ['ok'] });
    expect(classifyGuess(hops, 'container')).toEqual({ kind: 'unreached' });
    expect(classifyGuess(hops, 'listener')).toEqual({ kind: 'unreached' });
  });
});

const emptyGraph: InfraGraph = {
  environments: [],
  nodes: [],
  hosts: [],
  networks: [],
  dnsZones: [],
  networkPolicies: [],
};

describe('guessLayers', () => {
  const blocked = (host: string): TraceResult => ({
    ...result({ kind: 'blocked', symptom: 's' }),
    hops: [
      hop({ layer: 'client' }),
      hop({ layer: 'dns' }),
      hop({ layer: 'cloud-firewall', status: 'fail' }),
    ],
    target: { scheme: 'https', host, port: 443, path: '/', display: host },
  });

  it('keeps later layers after the failing one and drops the client', () => {
    const layers = guessLayers(emptyGraph, blocked('api.example.com'));
    expect(layers).toEqual([
      'dns',
      'routing',
      'cloud-firewall',
      'host-firewall',
      'listener',
      'docker-publish',
      'proxy',
      'docker-dns',
      'docker-network',
      'container',
    ]);
    expect(layers[layers.length - 1]).not.toBe('cloud-firewall');
  });

  it('adds dns only for names and optional layers only when the project has them', () => {
    const literal = blocked('203.0.113.7');
    literal.hops = literal.hops.filter((h) => h.layer !== 'dns');
    expect(guessLayers(emptyGraph, literal)).not.toContain('dns');
    const graph: InfraGraph = {
      ...emptyGraph,
      dnsZones: [
        {
          id: 'z',
          domain: 'example.com',
          provider: 'route53',
          cloudflare: null,
          records: [{ id: 'r', name: '@', type: 'A', value: '1.1.1.1', ttl: 60, proxied: true }],
        },
      ],
    };
    expect(guessLayers(graph, blocked('x.example.com'))).toContain('cdn');
    expect(guessLayers(emptyGraph, blocked('x.example.com'))).not.toContain('cdn');
  });
});

describe('applyGuess', () => {
  it('diagnoses on a correct guess without a penalty', () => {
    const next = applyGuess(initialDiagnosis(true), 'k', 'correct');
    expect(isDiagnosed(next, 'k')).toBe(true);
    expect(next.wrong).toBe(0);
  });

  it('counts wrong guesses per key and reveals after three', () => {
    let state = initialDiagnosis(true);
    state = applyGuess(state, 'k', 'passes');
    state = applyGuess(state, 'k', 'unreached');
    expect(isDiagnosed(state, 'k')).toBe(false);
    state = applyGuess(state, 'k', 'passes');
    expect(state.wrong).toBe(3);
    expect(isDiagnosed(state, 'k')).toBe(true);
    expect(isRevealed(state, 'k')).toBe(true);
  });

  it('ignores guesses on a diagnosed key', () => {
    const done = applyGuess(initialDiagnosis(true), 'k', 'correct');
    expect(applyGuess(done, 'k', 'passes')).toBe(done);
  });
});

describe('score', () => {
  it('subtracts penalties and floors at zero', () => {
    const state = { ...initialDiagnosis(true), wrong: 1, auditShown: true };
    expect(scoreOf(state, 1)).toBe(65);
    expect(scoreOf({ ...state, wrong: 20 }, 0)).toBe(0);
    expect(scoreOf(initialDiagnosis(true), 0)).toBe(100);
  });

  it('describes the penalties', () => {
    const state = { ...initialDiagnosis(true), wrong: 1, auditShown: true };
    expect(scoreBreakdown(state, 1)).toBe('1 wrong guess · 1 hint · audit shown');
    expect(scoreBreakdown(initialDiagnosis(true), 0)).toBe('no penalties');
  });
});

describe('stored data', () => {
  it('falls back to a clean state for junk', () => {
    expect(parseDiagnosis('x', true)).toEqual(initialDiagnosis(true));
    expect(parseDiagnosis({ enabled: 'yes', wrong: -1, diagnosed: [1, 'a'] }, false)).toEqual({
      ...initialDiagnosis(false),
      diagnosed: ['a'],
    });
  });

  it('round-trips a valid state', () => {
    const state = applyGuess(initialDiagnosis(true), 'k', 'passes');
    expect(parseDiagnosis(JSON.parse(JSON.stringify(state)) as unknown, false)).toEqual(state);
  });

  it('keeps only valid best scores and only improves them', () => {
    expect(parseBestScores({ a: 80, b: 'x', c: -1 })).toEqual({ a: 80 });
    const scores = { a: 80 };
    expect(withBestScore(scores, 'a', 70)).toBe(scores);
    expect(withBestScore(scores, 'a', 90)).toEqual({ a: 90 });
    expect(withBestScore(scores, 'b', 10)).toEqual({ a: 80, b: 10 });
  });
});
