import { describe, expect, it } from 'vitest';
import {
  allowIn,
  app,
  database,
  deploy,
  graphOf,
  graphWithHosts,
  graphWithStaging,
  inEnvironment,
  STAGING_ID,
} from '../testing';
import type { AppNode, InfraGraph } from '../model/types';
import {
  appendJournal,
  buildDebrief,
  debriefMarkdown,
  graphChanges,
  MAX_JOURNAL,
  type JournalEntry,
} from './debrief';
import type { Mission } from './types';

const clone = (graph: InfraGraph): InfraGraph => structuredClone(graph);

function appIn(graph: InfraGraph): AppNode {
  const node = graph.nodes.find((n): n is AppNode => n.kind === 'app');
  if (!node) throw new Error('no app');
  return node;
}

describe('graphChanges', () => {
  it('is empty for identical graphs', () => {
    const graph = graphOf(app('api'));
    expect(graphChanges(graph, clone(graph))).toEqual([]);
  });

  it('describes nested scalar fields with readable labels', () => {
    const before = graphOf(app('api'));
    const after = clone(before);
    appIn(after).resources.memoryMb = 1024;
    appIn(after).logging = { maxSizeMb: 10, maxFiles: 3 };
    const lines = graphChanges(before, after);
    expect(lines).toContainEqual({
      subject: 'service api',
      field: 'memory limit',
      before: String(appIn(before).resources.memoryMb),
      after: '1024',
    });
    expect(lines).toContainEqual({
      subject: 'service api',
      field: 'log rotation',
      before: 'none',
      after: '10 MB × 3 files',
    });
  });

  it('compares id-less arrays by index and prints readable values', () => {
    const before = graphOf(app('api'));
    appIn(before).listen = [{ address: '127.0.0.1', port: 3000, protocol: 'http' }];
    const after = clone(before);
    appIn(after).listen = [{ address: '0.0.0.0', port: 3000, protocol: 'http' }];
    expect(graphChanges(before, after)).toEqual([
      { subject: 'service api', field: 'listen', before: '127.0.0.1:3000', after: '0.0.0.0:3000' },
    ]);
  });

  it('never prints secret values', () => {
    const before = graphOf(app('api', [{ key: 'TOKEN', value: 'hunter2', secret: true }]));
    const after = clone(before);
    const variable = appIn(after).variables[0];
    if (!variable) throw new Error('no variable');
    variable.value = 'correct-horse';
    const added = appIn(after).variables;
    added.push({ key: 'NEW', value: 's3cret', secret: true });
    const text = JSON.stringify(graphChanges(before, after));
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('correct-horse');
    expect(text).not.toContain('s3cret');
    expect(text).toContain('•••• (changed)');
  });

  it('shows plain variable values', () => {
    const before = graphOf(app('api', [{ key: 'PORT', value: '3000', secret: false }]));
    const after = clone(before);
    const variable = appIn(after).variables[0];
    if (!variable) throw new Error('no variable');
    variable.value = '8080';
    expect(graphChanges(before, after)).toEqual([
      { subject: 'service api', field: 'variable PORT: value', before: '3000', after: '8080' },
    ]);
  });

  it('records added and removed entities and nested items', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    const host = hosts[0];
    if (!host) throw new Error('no host');
    const after = clone(graph);
    const afterHost = after.hosts[0];
    if (!afterHost) throw new Error('no host');
    allowIn(afterHost, 80);
    after.nodes.push(app('worker'));
    const lines = graphChanges(graph, after);
    expect(lines).toContainEqual({
      subject: `host ${host.name}`,
      field: 'cloud firewall: inbound rule',
      before: null,
      after: 'allow 80/tcp from 0.0.0.0/0',
    });
    expect(lines).toContainEqual({
      subject: 'service worker',
      field: 'service',
      before: null,
      after: 'app',
    });
    expect(graphChanges(after, graph).find((l) => l.subject === 'service worker')).toEqual({
      subject: 'service worker',
      field: 'service',
      before: 'app',
      after: null,
    });
  });

  it('names the environment when there are several, and resolves ids to names', () => {
    const before = graphWithStaging(inEnvironment(app('api'), STAGING_ID));
    const after = clone(before);
    appIn(after).replicas = 3;
    expect(graphChanges(before, after)[0]?.subject).toBe('service api (staging)');
  });

  it('describes a placement moving between hosts by host name', () => {
    const { graph, hosts } = graphWithHosts('hetzner', 'hetzner');
    const [a, b] = hosts;
    if (!a || !b) throw new Error('no hosts');
    const node = app('api');
    deploy(graph, node, a);
    const after = clone(graph);
    const moved = appIn(after);
    if (!moved.placement) throw new Error('not placed');
    moved.placement.hostId = b.id;
    expect(graphChanges(graph, after)).toEqual([
      { subject: 'service api', field: 'placed on', before: a.name, after: b.name },
    ]);
  });

  it('shows a deploy and an undeploy as placement none ↔ on host, not an empty label', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    const host = hosts[0];
    if (!host) throw new Error('no host');
    const after = clone(graph);
    const node = app('api');
    graph.nodes.push(structuredClone(node));
    deploy(after, node, host);
    const lines = graphChanges(graph, after);
    expect(lines).toContainEqual({
      subject: 'service api',
      field: 'placement',
      before: 'none',
      after: `on ${host.name}`,
    });
    expect(graphChanges(after, graph)).toContainEqual({
      subject: 'service api',
      field: 'placement',
      before: `on ${host.name}`,
      after: 'none',
    });
  });

  it('labels a change of docker networks by network name', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    const host = hosts[0];
    if (!host) throw new Error('no host');
    host.dockerNetworks.push({ id: 'dn-1', name: 'backend', cidr: '172.20.0.0/16' });
    deploy(graph, app('api'), host);
    const after = clone(graph);
    const placed = appIn(after).placement;
    if (!placed) throw new Error('not placed');
    placed.dockerNetworkIds = ['dn-1'];
    expect(graphChanges(graph, after)).toEqual([
      { subject: 'service api', field: 'docker networks', before: 'default', after: 'backend' },
    ]);
  });

  it('does not repeat the parent in nested labels', () => {
    const before = graphOf(database('db'));
    const db = before.nodes[0];
    if (db?.kind !== 'database') throw new Error('no db');
    db.backup = { schedule: 'daily', destination: 'named-volume', retentionDays: 7 };
    const after = clone(before);
    const changed = after.nodes[0];
    if (changed?.kind !== 'database' || !changed.backup) throw new Error('no backup');
    changed.backup.destination = 'object-storage';
    expect(graphChanges(before, after)).toEqual([
      {
        subject: 'service db',
        field: 'backup: destination',
        before: 'named-volume',
        after: 'object-storage',
      },
    ]);
  });

  it('reports one removal when the first of three id-less items is removed', () => {
    const before = graphOf(app('api'));
    appIn(before).listen = [
      { address: '0.0.0.0', port: 1000, protocol: 'http' },
      { address: '0.0.0.0', port: 2000, protocol: 'http' },
      { address: '0.0.0.0', port: 3000, protocol: 'http' },
    ];
    const after = clone(before);
    appIn(after).listen = appIn(after).listen.slice(1);
    expect(graphChanges(before, after)).toEqual([
      { subject: 'service api', field: 'listen', before: '0.0.0.0:1000', after: null },
    ]);
  });

  it('keeps a stable order', () => {
    const before = graphOf(app('a'), database('db'));
    const after = clone(before);
    appIn(after).replicas = 2;
    const db = after.nodes[1];
    if (db?.kind !== 'database') throw new Error('no db');
    db.version = '99';
    expect(graphChanges(before, after).map((l) => l.subject)).toEqual(['service a', 'service db']);
  });
});

const entry = (
  at: number,
  kind: JournalEntry['kind'],
  text: string,
  ok: boolean,
  firstLine?: string,
): JournalEntry =>
  firstLine === undefined ? { at, kind, text, ok } : { at, kind, text, ok, firstLine };

const mission = (broken: boolean): Mission => ({
  id: 'm',
  number: 4,
  title: 'Fix it',
  tagline: '',
  brief: [],
  topics: [],
  build: () => {
    throw new Error('not used');
  },
  goals: [
    {
      id: 'g',
      text: 'Reach the api',
      keep: false,
      check: (graph) =>
        graph.nodes.length > 0
          ? { done: true, detail: null, trace: null }
          : { done: false, detail: 'nothing deployed', trace: null },
    },
  ],
  hints: [],
  lessons: [{ text: 'Check the listener.', docsUrl: 'https://example.com/docs' }],
  ...(broken
    ? {
        incident: {
          code: 'X1',
          level: 1 as const,
          alert: [],
          rootCauses: [
            {
              title: 'Bound to loopback',
              explanation: 'why',
              fix: 'bind 0.0.0.0',
              docsUrl: 'https://example.com/rc',
            },
          ],
        },
      }
    : {}),
});

describe('buildDebrief', () => {
  const start = graphOf();
  const end = graphOf(app('api'));
  const journal = [
    entry(1_000, 'command', 'laptop$ curl https://x', false, 'curl: (7) Failed to connect'),
    entry(2_000, 'hint', 'Hint 1', true),
    entry(3_000, 'goal', 'Goal done: Reach the api', true),
    entry(4_000, 'command', 'laptop$ curl https://x', true, 'HTTP/2 200'),
    entry(5_000, 'trace', 'internet -> https://x', true, 'Reached api'),
  ];

  it('collects what was broken, the changes and before/after evidence', () => {
    const debrief = buildDebrief({
      mission: mission(false),
      startGraph: start,
      endGraph: end,
      journal,
      diagnosisScore: 85,
      startedAt: 0,
      completedAt: null,
      hints: 1,
    });
    expect(debrief.broken).toEqual([{ text: 'Reach the api', detail: 'nothing deployed' }]);
    expect(debrief.changes).toEqual([
      { subject: 'service api', field: 'service', before: null, after: 'app' },
    ]);
    expect(debrief.evidence).toEqual([
      {
        kind: 'command',
        text: 'laptop$ curl https://x',
        before: { at: 1_000, firstLine: 'curl: (7) Failed to connect' },
        after: { at: 4_000, firstLine: 'HTTP/2 200' },
      },
    ]);
    expect(debrief.durationMs).toBe(3_000);
    expect(debrief.score).toBe(85);
    expect(debrief.number).toBe(4);
    expect(debrief.rootCauses).toEqual([]);
    expect(debrief.timeline.map((t) => t.offsetMs)).toEqual([1_000, 2_000, 3_000, 4_000, 5_000]);
  });

  it('stops the clock at the completion time', () => {
    const debrief = buildDebrief({
      mission: mission(false),
      startGraph: start,
      endGraph: end,
      journal,
      diagnosisScore: null,
      startedAt: 0,
      completedAt: 3_500,
      hints: 0,
    });
    expect(debrief.durationMs).toBe(3_500);
  });

  it('omits changes and broken goals without a start graph', () => {
    const debrief = buildDebrief({
      mission: mission(false),
      startGraph: null,
      endGraph: end,
      journal: [],
      diagnosisScore: null,
      startedAt: null,
      completedAt: null,
      hints: 0,
    });
    expect(debrief.broken).toBeNull();
    expect(debrief.changes).toBeNull();
    expect(debrief.durationMs).toBeNull();
    expect(debriefMarkdown(debrief)).toContain('Not recorded');
  });

  it('adds root causes for incidents and does not pair a command that never failed', () => {
    const debrief = buildDebrief({
      mission: mission(true),
      startGraph: start,
      endGraph: end,
      journal: [entry(1, 'command', 'ls', true), entry(2, 'command', 'ls', true)],
      diagnosisScore: null,
      startedAt: 0,
      completedAt: null,
      hints: 0,
    });
    expect(debrief.evidence).toEqual([]);
    expect(debrief.number).toBeNull();
    expect(debrief.rootCauses).toHaveLength(1);
  });
});

describe('debriefMarkdown', () => {
  it('renders every section as plain text', () => {
    const markdown = debriefMarkdown(
      buildDebrief({
        mission: mission(true),
        startGraph: graphOf(),
        endGraph: graphOf(app('api')),
        journal: [
          entry(1_000, 'command', 'laptop$ curl x', false, 'refused'),
          entry(65_000, 'command', 'laptop$ curl x', true, '200'),
        ],
        diagnosisScore: null,
        startedAt: 0,
        completedAt: null,
        hints: 2,
      }),
    );
    expect(markdown).toContain('# Debrief: Incident X1: Fix it');
    expect(markdown).toContain('- Hints used: 2');
    expect(markdown).toContain('- Reach the api: nothing deployed');
    expect(markdown).toContain('  - service: added app');
    expect(markdown).toContain('  - before: refused');
    expect(markdown).toContain('  - after: 200');
    expect(markdown).toContain('- +1:05 command (ok): laptop$ curl x');
    expect(markdown).toContain('## Lessons');
    expect(markdown).toContain('## Root causes');
  });
});

describe('appendJournal', () => {
  it('keeps the newest entries', () => {
    let journal: readonly JournalEntry[] = [];
    for (let i = 0; i < MAX_JOURNAL + 5; i++)
      journal = appendJournal(journal, entry(i, 'hint', 'h', true));
    expect(journal).toHaveLength(MAX_JOURNAL);
    expect(journal[0]?.at).toBe(5);
  });
});
