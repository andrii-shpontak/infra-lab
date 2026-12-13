import type { InfraGraph } from '../model/types';
import { evaluateMission } from './evaluate';
import type { IncidentRootCause, Mission, MissionLesson } from './types';

export type JournalKind = 'command' | 'trace' | 'hint' | 'goal' | 'simulation';

export interface JournalEntry {
  /** Epoch milliseconds. */
  at: number;
  kind: JournalKind;
  text: string;
  ok: boolean;
  firstLine?: string;
}

export const MAX_JOURNAL = 300;

/** Oldest entries go first, so a long session keeps its most recent steps. */
export function appendJournal(
  journal: readonly JournalEntry[],
  entry: JournalEntry,
): readonly JournalEntry[] {
  return [...journal, entry].slice(-MAX_JOURNAL);
}

/** `before`/`after` are `null` when the field did not exist on that side. */
export interface ChangeLine {
  subject: string;
  field: string;
  before: string | null;
  after: string | null;
}

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const MASK = '••••';
const MASK_CHANGED = '•••• (changed)';

/** Collections whose singular reads badly when derived by stripping the `s`. */
const SINGULAR: Readonly<Record<string, string>> = {
  nodes: 'service',
  dnsZones: 'DNS zone',
  networkPolicies: 'network policy',
  inbound: 'inbound rule',
  records: 'DNS record',
  routes: 'route',
  wafRules: 'WAF rule',
  cacheRules: 'cache rule',
  listen: 'listen',
  publish: 'published port',
  logging: 'log rotation',
  dockerNetworks: 'Docker network',
  nodePools: 'node pool',
  ingress: 'ingress rule',
};

/**
 * Keyed by the dotted field path inside an entity. An empty label drops that
 * segment, so `resources.memoryMb` reads `memory limit`, not `resources: memory mb`.
 */
const FIELD_LABELS: Readonly<Record<string, string>> = {
  resources: '',
  'resources.memoryMb': 'memory limit',
  'resources.cpu': 'cpu limit',
  logging: 'log rotation',
  'logging.maxSizeMb': 'max size (MB)',
  'logging.maxFiles': 'max files',
  'backup.destination': 'destination',
  cloudFirewall: 'cloud firewall',
  hostFirewall: 'host firewall',
  placement: '',
  'placement.hostId': 'placed on',
  environmentId: 'environment',
  'placement.dockerNetworkIds': 'docker networks',
  sslMode: 'SSL mode',
  tls: 'TLS',
  healthcheck: 'health check',
  healthChecks: 'health checks',
};

const TOP_LABELS: Readonly<Record<string, string>> = {
  nodes: 'service',
  hosts: 'host',
  networks: 'network',
  dnsZones: 'DNS zone',
  networkPolicies: 'network policy',
  environments: 'environment',
};

const humanize = (key: string): string =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .trim();

const singular = (key: string): string => SINGULAR[key] ?? humanize(key).replace(/s$/, '');

interface Names {
  get(id: string): string | undefined;
}

const str = (value: unknown): string => (typeof value === 'string' ? value : String(value));

/** Ids are opaque to the reader, so any value that is the id of a named entity is shown by name. */
function collectNames(value: unknown, names: Map<string, string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectNames(item, names);
  } else if (isFields(value)) {
    const name = value.name ?? value.domain;
    if (typeof value.id === 'string' && typeof name === 'string') names.set(value.id, name);
    for (const child of Object.values(value)) collectNames(child, names);
  }
}

type Summarize = (fields: Fields, names: Names) => string;

const nameOf = (names: Names, value: unknown): string => names.get(str(value)) ?? str(value);

const SUMMARIES: Readonly<Record<string, Summarize>> = {
  listen: (f) => `${str(f.address)}:${str(f.port)}${f.protocol === 'tcp' ? ' tcp' : ''}`,
  publish: (f) =>
    `${str(f.hostAddress)}:${str(f.hostPort)} → ${str(f.containerPort)}/${str(f.protocol)}`,
  inbound: (f) => {
    const ports = isFields(f.ports) ? f.ports : { from: '?', to: '?' };
    const range = ports.from === ports.to ? str(ports.from) : `${str(ports.from)}-${str(ports.to)}`;
    return `allow ${range}/${str(f.protocol)} from ${str(f.source)}`;
  },
  logging: (f) => `${str(f.maxSizeMb)} MB × ${str(f.maxFiles)} files`,
  records: (f) => `${str(f.type)} ${str(f.name)} → ${str(f.value)}`,
  routes: (f, names) =>
    `${str(f.host) || 'any host'}${str(f.pathPrefix)} → ${nameOf(names, f.targetId)}:${str(f.targetPort)}`,
  variables: (f) => (f.secret === true ? MASK : str(f.value)),
  placement: (f, names) => `on ${nameOf(names, f.hostId)}`,
  listeners: (f) => `${str(f.protocol)}:${str(f.port)}`,
  targets: (f, names) => `${nameOf(names, f.hostId)}:${str(f.port)}`,
};

const ITEM_LABELS: Readonly<Record<string, Summarize>> = {
  inbound: (f) => {
    const ports = isFields(f.ports) ? f.ports : { from: '?', to: '?' };
    const range = ports.from === ports.to ? str(ports.from) : `${str(ports.from)}-${str(ports.to)}`;
    return `${range}/${str(f.protocol)}`;
  },
  routes: (f) => `${str(f.host) || 'any host'}${str(f.pathPrefix)}`,
  records: (f) => `${str(f.type)} ${str(f.name)}`,
};

function genericSummary(fields: Fields, names: Names): string {
  return Object.entries(fields)
    .filter(([key]) => key !== 'id')
    .map(([key, value]) => `${humanize(key)} ${show(value, key, names)}`)
    .join(', ');
}

function show(value: unknown, key: string, names: Names): string {
  if (value === null) return 'none';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value === 'string') return value === '' ? '(empty)' : (names.get(value) ?? value);
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) {
    return value.length === 0 ? 'none' : value.map((item) => show(item, key, names)).join(', ');
  }
  if (isFields(value)) return (SUMMARIES[key] ?? genericSummary)(value, names);
  return str(value);
}

function itemLabel(fields: Fields, key: string, names: Names): string {
  const custom = ITEM_LABELS[key];
  if (custom) return custom(fields, names);
  for (const field of ['name', 'domain', 'key', 'description']) {
    const value = fields[field];
    if (typeof value === 'string' && value !== '') return value;
  }
  return show(fields, key, names);
}

function identityOf(value: unknown): string | null {
  if (!isFields(value)) return null;
  if (typeof value.id === 'string') return value.id;
  return typeof value.key === 'string' ? value.key : null;
}

interface Path {
  keys: string[];
  parts: string[];
}

interface Walk {
  names: Map<string, string>;
  lines: ChangeLine[];
  subject: string;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function push(walk: Walk, parts: string[], before: string | null, after: string | null): void {
  walk.lines.push({ subject: walk.subject, field: parts.join(': '), before, after });
}

function diffLeaf(walk: Walk, before: unknown, after: unknown, path: Path, mask: boolean): void {
  if (same(before, after)) return;
  const key = path.keys.at(-1) ?? '';
  const shown = (value: unknown): string | null =>
    value === undefined ? null : mask ? MASK : show(value, key, walk.names);
  const next = shown(after);
  push(
    walk,
    path.parts,
    shown(before),
    mask && before !== undefined && after !== undefined ? MASK_CHANGED : next,
  );
}

function diffValue(walk: Walk, before: unknown, after: unknown, path: Path, mask: boolean): void {
  if (isFields(before) && isFields(after)) diffFields(walk, before, after, path);
  else diffLeaf(walk, before, after, path, mask);
}

function diffFields(walk: Walk, before: Fields, after: Fields, path: Path): void {
  const secret = before.secret === true || after.secret === true;
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === 'id') continue;
    const a = before[key];
    const b = after[key];
    if (Array.isArray(a) || Array.isArray(b)) {
      diffArray(walk, Array.isArray(a) ? a : null, Array.isArray(b) ? b : null, key, path);
      continue;
    }
    const keys = [...path.keys, key];
    const configured = FIELD_LABELS[keys.join('.')] ?? humanize(key);
    const descends = isFields(a) && isFields(b);
    const label = configured === '' && !descends ? humanize(key) : configured;
    const child: Path = { keys, parts: label === '' ? path.parts : [...path.parts, label] };
    diffValue(walk, a, b, child, secret && key === 'value');
  }
}

function diffArray(
  walk: Walk,
  before: unknown[] | null,
  after: unknown[] | null,
  key: string,
  parent: Path,
): void {
  const a = before ?? [];
  const b = after ?? [];
  const keys = [...parent.keys, key];
  const label = FIELD_LABELS[keys.join('.')] ?? humanize(key);
  const whole = (): void => {
    const child: Path = { keys, parts: [...parent.parts, label] };
    diffLeaf(walk, before ?? undefined, after ?? undefined, child, false);
  };
  const items = [...a, ...b];
  if (!items.some(isFields)) {
    whole();
    return;
  }
  if (items.every((item) => identityOf(item) !== null)) {
    const byId = (list: unknown[]): Map<string, Fields> =>
      new Map(list.filter(isFields).map((item) => [identityOf(item) ?? '', item]));
    const oldItems = byId(a);
    const newItems = byId(b);
    const noun = singular(key);
    for (const id of new Set([...oldItems.keys(), ...newItems.keys()])) {
      const old = oldItems.get(id);
      const next = newItems.get(id);
      if (old && next) {
        const segment = `${noun} ${itemLabel(next, key, walk.names)}`;
        diffFields(walk, old, next, { keys, parts: [...parent.parts, segment] });
      } else {
        push(
          walk,
          [...parent.parts, noun],
          old ? show(old, key, walk.names) : null,
          next ? show(next, key, walk.names) : null,
        );
      }
    }
    return;
  }
  const added = [...b];
  const removed = a.filter((item) => {
    const match = added.findIndex((candidate) => same(candidate, item));
    if (match === -1) return true;
    added.splice(match, 1);
    return false;
  });
  const count = Math.max(removed.length, added.length);
  for (let index = 0; index < count; index++) {
    const noun = count > 1 ? `${singular(key)} #${String(index + 1)}` : singular(key);
    diffLeaf(walk, removed[index], added[index], { keys, parts: [...parent.parts, noun] }, false);
  }
}

function subjectOf(fields: Fields, noun: string, environments: number, names: Names): string {
  const name = fields.name ?? fields.domain ?? fields.id;
  const environment =
    environments > 1 && typeof fields.environmentId === 'string'
      ? ` (${names.get(fields.environmentId) ?? fields.environmentId})`
      : '';
  return `${noun} ${str(name)}${environment}`;
}

function topSummary(fields: Fields): string {
  return ['kind', 'engine', 'type', 'provider', 'tier', 'cidr', 'domain']
    .map((key) => fields[key])
    .filter((value): value is string => typeof value === 'string')
    .join(' ');
}

/**
 * Walks both graphs generically: collections of entities are matched by id,
 * nested objects are descended, so a field added to the model shows up here
 * without being listed. Secret variable values are never printed.
 */
export function graphChanges(before: InfraGraph, after: InfraGraph): ChangeLine[] {
  const old: unknown = before;
  const next: unknown = after;
  if (!isFields(old) || !isFields(next)) return [];
  const names = new Map<string, string>();
  collectNames(old, names);
  collectNames(next, names);
  const environmentCount = Array.isArray(next.environments) ? next.environments.length : 0;
  const walk: Walk = { names, lines: [], subject: '' };
  for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
    const a = old[key];
    const b = next[key];
    if (!Array.isArray(a) && !Array.isArray(b)) continue;
    const noun = TOP_LABELS[key] ?? singular(key);
    const index = (list: unknown): Map<string, Fields> =>
      new Map(
        (Array.isArray(list) ? list : [])
          .filter(isFields)
          .map((item) => [identityOf(item) ?? '', item]),
      );
    const oldEntities = index(a);
    const newEntities = index(b);
    for (const id of new Set([...oldEntities.keys(), ...newEntities.keys()])) {
      const was = oldEntities.get(id);
      const now = newEntities.get(id);
      const subject = subjectOf(now ?? was ?? {}, noun, environmentCount, names);
      walk.subject = subject;
      if (was && now) diffFields(walk, was, now, { keys: [], parts: [] });
      else {
        push(
          walk,
          [noun],
          was ? topSummary(was) || 'present' : null,
          now ? topSummary(now) || 'present' : null,
        );
      }
    }
  }
  return walk.lines;
}

export interface BrokenGoal {
  text: string;
  detail: string | null;
}

export interface EvidenceStep {
  at: number;
  firstLine: string | null;
}

/** The same command or trace, first failing and later passing. */
export interface EvidencePair {
  kind: 'command' | 'trace';
  text: string;
  before: EvidenceStep;
  after: EvidenceStep;
}

export interface TimelineItem {
  /** Milliseconds since the mission started; `null` when the start time is unknown. */
  offsetMs: number | null;
  kind: JournalKind;
  text: string;
  ok: boolean;
  firstLine: string | null;
}

export interface Debrief {
  title: string;
  /** `null` for generated incidents. */
  number: number | null;
  incidentCode: string | null;
  durationMs: number | null;
  hints: number;
  score: number | null;
  broken: BrokenGoal[] | null;
  changes: ChangeLine[] | null;
  evidence: EvidencePair[];
  timeline: TimelineItem[];
  lessons: MissionLesson[];
  rootCauses: IncidentRootCause[];
}

export interface DebriefInput {
  mission: Mission;
  startGraph: InfraGraph | null;
  endGraph: InfraGraph;
  journal: readonly JournalEntry[];
  diagnosisScore: number | null;
  startedAt: number | null;
  completedAt: number | null;
  hints: number;
}

export const MAX_TIMELINE = 40;

function evidenceOf(journal: readonly JournalEntry[]): EvidencePair[] {
  const groups = new Map<string, JournalEntry[]>();
  for (const entry of journal) {
    if (entry.kind !== 'command' && entry.kind !== 'trace') continue;
    const key = `${entry.kind}\n${entry.text}`;
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  const pairs: EvidencePair[] = [];
  for (const entries of groups.values()) {
    const failed = entries.findIndex((entry) => !entry.ok);
    if (failed === -1) continue;
    const failure = entries[failed];
    const success = entries.slice(failed + 1).find((entry) => entry.ok);
    if (!failure || !success) continue;
    pairs.push({
      kind: failure.kind === 'trace' ? 'trace' : 'command',
      text: failure.text,
      before: { at: failure.at, firstLine: failure.firstLine ?? null },
      after: { at: success.at, firstLine: success.firstLine ?? null },
    });
  }
  return pairs.sort((a, b) => a.before.at - b.before.at);
}

function durationOf(
  journal: readonly JournalEntry[],
  startedAt: number | null,
  completedAt: number | null,
): number | null {
  if (startedAt === null) return null;
  if (completedAt !== null) return Math.max(0, completedAt - startedAt);
  const finish = journal.findLast((entry) => entry.kind === 'goal' && entry.ok) ?? journal.at(-1);
  return finish ? Math.max(0, finish.at - startedAt) : null;
}

export function buildDebrief(input: DebriefInput): Debrief {
  const { mission, startGraph, endGraph, journal, startedAt, completedAt } = input;
  const broken =
    startGraph === null
      ? null
      : evaluateMission(mission, startGraph)
          .goals.filter((goal) => !goal.done)
          .map((goal) => ({ text: goal.text, detail: goal.detail }));
  return {
    title: mission.title,
    number: mission.incident === undefined ? mission.number : null,
    incidentCode: mission.incident?.code ?? null,
    durationMs: durationOf(journal, startedAt, completedAt),
    hints: input.hints,
    score: input.diagnosisScore,
    broken,
    changes: startGraph === null ? null : graphChanges(startGraph, endGraph),
    evidence: evidenceOf(journal),
    timeline: journal.slice(-MAX_TIMELINE).map((entry) => ({
      offsetMs: startedAt === null ? null : Math.max(0, entry.at - startedAt),
      kind: entry.kind,
      text: entry.text,
      ok: entry.ok,
      firstLine: entry.firstLine ?? null,
    })),
    lessons: mission.lessons,
    rootCauses: mission.incident?.rootCauses ?? [],
  };
}

/** `m:ss`, or `h:mm:ss` past an hour. */
export function formatClock(ms: number): string {
  const total = Math.floor(ms / 1000);
  const seconds = String(total % 60).padStart(2, '0');
  const minutes = Math.floor(total / 60);
  return minutes >= 60
    ? `${String(Math.floor(minutes / 60))}:${String(minutes % 60).padStart(2, '0')}:${seconds}`
    : `${String(minutes)}:${seconds}`;
}

const offsetText = (offsetMs: number | null): string =>
  offsetMs === null ? '' : `+${formatClock(offsetMs)} `;

export function describeChange(line: ChangeLine): string {
  if (line.before === null) return `${line.field}: added ${line.after ?? ''}`.trim();
  if (line.after === null) return `${line.field}: removed ${line.before}`;
  return `${line.field}: ${line.before} → ${line.after}`;
}

export function debriefMarkdown(debrief: Debrief): string {
  const heading =
    debrief.incidentCode === null
      ? `Mission ${String(debrief.number)}: ${debrief.title}`
      : `Incident ${debrief.incidentCode}: ${debrief.title}`;
  const out: string[] = [`# Debrief: ${heading}`, ''];
  if (debrief.durationMs !== null) out.push(`- Time: ${formatClock(debrief.durationMs)}`);
  out.push(`- Hints used: ${String(debrief.hints)}`);
  if (debrief.score !== null) out.push(`- Score: ${String(debrief.score)}`);

  out.push('', '## What was broken');
  if (debrief.broken === null) {
    out.push('Not recorded: this mission started before debriefs existed.');
  } else if (debrief.broken.length === 0) {
    out.push('Nothing: every goal already held at the start.');
  } else {
    for (const goal of debrief.broken) {
      out.push(`- ${goal.text}${goal.detail === null ? '' : `: ${goal.detail}`}`);
    }
  }

  out.push('', '## What you changed');
  if (debrief.changes === null) {
    out.push('Not recorded: this mission started before debriefs existed.');
  } else if (debrief.changes.length === 0) {
    out.push('No changes to the model.');
  } else {
    let subject: string | null = null;
    for (const line of debrief.changes) {
      if (line.subject !== subject) {
        subject = line.subject;
        out.push(`- ${subject}`);
      }
      out.push(`  - ${describeChange(line)}`);
    }
  }

  out.push('', '## How you found it');
  if (debrief.evidence.length === 0) {
    out.push('No command or trace went from failing to passing.');
  }
  for (const pair of debrief.evidence) {
    out.push(`- \`${pair.text}\``);
    out.push(`  - before: ${pair.before.firstLine ?? '(no output)'}`);
    out.push(`  - after: ${pair.after.firstLine ?? '(no output)'}`);
  }

  out.push('', '## Timeline');
  if (debrief.timeline.length === 0) out.push('Nothing was recorded.');
  for (const item of debrief.timeline) {
    const mark = item.ok ? 'ok' : 'failed';
    const tail = item.firstLine === null ? '' : ` -> ${item.firstLine}`;
    out.push(`- ${offsetText(item.offsetMs)}${item.kind} (${mark}): ${item.text}${tail}`);
  }

  out.push('', '## Lessons');
  for (const lesson of debrief.lessons) out.push(`- ${lesson.text} (${lesson.docsUrl})`);

  if (debrief.rootCauses.length > 0) {
    out.push('', '## Root causes');
    for (const cause of debrief.rootCauses) {
      out.push(`- ${cause.title}: ${cause.explanation}`);
      out.push(`  - Fix: ${cause.fix} (${cause.docsUrl})`);
    }
  }
  return `${out.join('\n')}\n`;
}
