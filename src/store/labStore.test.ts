import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../engine/counterRandom';
import { graphOf } from '../engine/testing';
import { deriveEdges, diffEnvironments, type TraceRequest } from '../engine';
import { createLabStore, HISTORY_LIMIT, type LabStore } from './labStore';
import type { Persistence } from './persistence';
import { fakePersistence } from './testPersistence';

function setup(
  templateId: 'blank' | 'node-postgres' | 'fullstack' | 'multi-cloud' = 'blank',
): LabStore {
  let tick = 0;
  const store = createLabStore({
    random: createCounterRandom(),
    persistence: fakePersistence(),
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, (tick += 1))),
  });
  store.getState().newProject(templateId);
  return store;
}

const nodeNames = (store: LabStore): string[] =>
  store.getState().project?.graph.nodes.map((n) => n.name) ?? [];

describe('commit, undo and redo', () => {
  it('records a change, undoes it and redoes it', () => {
    const store = setup();
    store.getState().addNode({ kind: 'app' }, { x: 10, y: 20 });
    expect(nodeNames(store)).toEqual(['app']);
    expect(store.getState().history.past).toHaveLength(1);

    store.getState().undo();
    expect(nodeNames(store)).toEqual([]);
    expect(store.getState().project?.layout).toEqual({});
    expect(store.getState().history.future).toHaveLength(1);

    store.getState().redo();
    expect(nodeNames(store)).toEqual(['app']);
    expect(store.getState().history.future).toHaveLength(0);
  });

  it('clears the redo stack on a new change', () => {
    const store = setup();
    store.getState().addNode({ kind: 'app' }, { x: 0, y: 0 });
    store.getState().undo();
    store.getState().addNode({ kind: 'database', engine: 'redis' }, { x: 0, y: 0 });
    expect(store.getState().history.future).toHaveLength(0);
  });

  it('keeps at most the history limit', () => {
    const store = setup();
    store.getState().addNode({ kind: 'app' }, { x: 0, y: 0 });
    const id = store.getState().selection?.id;
    if (id === undefined) throw new Error('Expected the new node to be selected');
    for (let i = 0; i < HISTORY_LIMIT + 20; i += 1) {
      store.getState().moveNode(id, { x: i + 1, y: 0 });
    }
    expect(store.getState().history.past).toHaveLength(HISTORY_LIMIT);
  });

  it('does not record a no-op edit', () => {
    const store = setup();
    store.getState().addNode({ kind: 'app' }, { x: 5, y: 5 });
    const id = store.getState().selection?.id;
    if (id === undefined) throw new Error('Expected the new node to be selected');
    const before = store.getState().history.past.length;
    store.getState().moveNode(id, { x: 5, y: 5 });
    store.getState().updateNode(id, () => undefined);
    expect(store.getState().history.past).toHaveLength(before);
  });
});

describe('operations', () => {
  it('does not write a failed connect to the history', () => {
    const store = setup('node-postgres');
    const nodes = store.getState().project?.graph.nodes ?? [];
    const postgres = nodes.find((n) => n.name === 'postgres');
    const api = nodes.find((n) => n.name === 'api');
    if (!postgres || !api) throw new Error('Template nodes missing');
    const before = store.getState().history.past.length;

    store.getState().connect(postgres.id, api.id);

    expect(store.getState().history.past).toHaveLength(before);
    expect(store.getState().toast?.kind).toBe('error');
  });

  it('connects through the history so undo removes the edge', () => {
    const store = setup('fullstack');
    const nodes = store.getState().project?.graph.nodes ?? [];
    const web = nodes.find((n) => n.name === 'web');
    const redis = nodes.find((n) => n.name === 'redis');
    if (!web || !redis) throw new Error('Template nodes missing');
    const edgesBefore = deriveEdges(store.getState().project?.graph ?? graphOf()).length;

    store.getState().connect(web.id, redis.id);
    expect(deriveEdges(store.getState().project?.graph ?? graphOf())).toHaveLength(edgesBefore + 1);

    store.getState().undo();
    expect(deriveEdges(store.getState().project?.graph ?? graphOf())).toHaveLength(edgesBefore);
  });

  it('removeNode drops the layout entry and the selection', () => {
    const store = setup('node-postgres');
    const postgres = store.getState().project?.graph.nodes.find((n) => n.name === 'postgres');
    if (!postgres) throw new Error('Template node missing');
    store.getState().select({ type: 'service', id: postgres.id });

    store.getState().removeNode(postgres.id);

    const project = store.getState().project;
    expect(project?.graph.nodes.map((n) => n.name)).toEqual(['api']);
    expect(project?.layout[postgres.id]).toBeUndefined();
    expect(store.getState().selection).toBeNull();

    store.getState().undo();
    expect(store.getState().project?.layout[postgres.id]).toBeDefined();
  });

  it('duplicateNode adds an unplaced copy, selects it and undoes in one step', () => {
    const store = setup('node-postgres');
    const api = store.getState().project?.graph.nodes.find((n) => n.name === 'api');
    if (!api) throw new Error('Template node missing');
    const before = store.getState().history.past.length;

    store.getState().duplicateNode(api.id);

    const project = store.getState().project;
    const copy = project?.graph.nodes.find((n) => n.name === 'api-2');
    expect(copy?.placement).toBeNull();
    expect(copy?.variables).toEqual(api.variables);
    expect(project?.layout[copy?.id ?? '']).toBeDefined();
    expect(store.getState().selection).toEqual({ type: 'service', id: copy?.id });
    expect(store.getState().history.past).toHaveLength(before + 1);

    store.getState().undo();
    expect(nodeNames(store)).not.toContain('api-2');
  });

  it('rewrites references on rename and reports a failed rename', () => {
    const store = setup('node-postgres');
    const postgres = store.getState().project?.graph.nodes.find((n) => n.name === 'postgres');
    if (!postgres) throw new Error('Template node missing');

    store.getState().renameNode(postgres.id, 'db');
    const api = store.getState().project?.graph.nodes.find((n) => n.name === 'api');
    expect(api?.variables.some((v) => v.value.includes('${{db.DATABASE_URL}}'))).toBe(true);

    const before = store.getState().history.past.length;
    store.getState().renameNode(postgres.id, 'Bad Name');
    expect(store.getState().history.past).toHaveLength(before);
    expect(store.getState().toast?.kind).toBe('error');
  });

  it('places a new node away from an existing one', () => {
    const store = setup();
    store.getState().addNode({ kind: 'app' }, { x: 100, y: 100 });
    store.getState().addNode({ kind: 'app' }, { x: 100, y: 100 });
    const positions = Object.values(store.getState().project?.layout ?? {});
    expect(positions).toHaveLength(2);
    expect(positions[0]).not.toEqual(positions[1]);
  });
});

describe('topology', () => {
  const placements = (store: LabStore): (string | null)[] =>
    store.getState().project?.graph.nodes.map((n) => n.placement?.hostId ?? null) ?? [];

  it('removeHost unplaces its services and undo restores everything', () => {
    const store = setup('multi-cloud');
    const before = store.getState().project;
    const host = before?.graph.hosts.find((h) => h.name === 'app-1');
    if (!host) throw new Error('Template host missing');
    store.getState().select({ type: 'host', id: host.id });

    store.getState().removeHost(host.id);
    expect(placements(store)).toContain(null);
    expect(store.getState().project?.graph.hosts.map((h) => h.name)).toEqual(['db-1']);
    expect(store.getState().selection).toBeNull();

    store.getState().undo();
    expect(store.getState().project?.graph).toEqual(before?.graph);
  });

  it('a failed attachHost writes no history and shows a toast', () => {
    const store = setup('multi-cloud');
    const graph = store.getState().project?.graph;
    const hetzner = graph?.hosts.find((h) => h.provider === 'hetzner');
    if (!hetzner) throw new Error('Template host missing');
    store.getState().addPrivateNetwork('vpc', 'aws');
    const vpc = store.getState().project?.graph.networks.find((n) => n.kind === 'vpc');
    if (!vpc) throw new Error('VPC missing');
    const before = store.getState().history.past.length;

    store.getState().attachHost(hetzner.id, vpc.id);

    expect(store.getState().history.past).toHaveLength(before);
    expect(store.getState().toast?.kind).toBe('error');
  });

  it('addManagedHost needs an AWS VPC: without one it only shows a toast', () => {
    const store = setup('multi-cloud');
    const before = store.getState().history.past.length;
    store.getState().addManagedHost('load-balancer');
    expect(store.getState().history.past).toHaveLength(before);
    expect(store.getState().toast).toMatchObject({ kind: 'error' });
    expect(store.getState().toast?.text).toContain('AWS VPC');
  });

  it('addManagedHost adds an ALB and an RDS instance to the AWS VPC as one undo step each', () => {
    const store = setup('blank');
    store.getState().addPrivateNetwork('vpc', 'aws');
    store.getState().addManagedHost('load-balancer');
    store.getState().addManagedHost('managed-database');
    const hosts = store.getState().project?.graph.hosts ?? [];
    expect(hosts.map((h) => h.kind)).toEqual(['load-balancer', 'managed-database']);
    expect(store.getState().selection).toMatchObject({ type: 'host', id: hosts[1]?.id });
    store.getState().undo();
    expect(store.getState().project?.graph.hosts).toHaveLength(1);
  });

  it('persists the config view like the others', () => {
    const store = setup();
    store.getState().setView('config');
    expect(store.getState().view).toBe('config');
  });

  it('switching the view is not an undo step', () => {
    const store = setup('multi-cloud');
    const before = store.getState().history.past.length;
    store.getState().setView('topology');
    expect(store.getState().view).toBe('topology');
    expect(store.getState().history.past).toHaveLength(before);
  });

  it('placing a service on its own host writes no history', () => {
    const store = setup('multi-cloud');
    const graph = store.getState().project?.graph;
    const api = graph?.nodes.find((n) => n.name === 'api');
    if (!api?.placement) throw new Error('Template service missing');
    const before = store.getState().history.past.length;
    store.getState().placeService(api.id, api.placement.hostId);
    expect(store.getState().history.past).toHaveLength(before);
  });

  it('moves a service to another host and undo brings it back', () => {
    const store = setup('multi-cloud');
    const graph = store.getState().project?.graph;
    const api = graph?.nodes.find((n) => n.name === 'api');
    const db = graph?.hosts.find((h) => h.name === 'db-1');
    if (!api || !db) throw new Error('Template data missing');
    const original = api.placement?.hostId;

    store.getState().placeService(api.id, db.id);
    expect(
      store.getState().project?.graph.nodes.find((n) => n.id === api.id)?.placement?.hostId,
    ).toBe(db.id);
    store.getState().undo();
    expect(
      store.getState().project?.graph.nodes.find((n) => n.id === api.id)?.placement?.hostId,
    ).toBe(original);
  });
});

describe('trace and bottom panel state', () => {
  const request: TraceRequest = { source: { kind: 'internet' }, target: 'https://example.com' };

  it('keeps trace actions out of the undo history', () => {
    const store = setup('multi-cloud');
    const before = store.getState().history;
    const state = store.getState();
    state.setTrace(request);
    state.openTrace(request);
    state.setBottomPanel({ open: false });
    state.toggleAuditRule('no-firewall');
    state.setLaptopIp('198.51.100.7');
    expect(store.getState().history).toBe(before);
  });

  it('opens the trace tab and sets the request', () => {
    const store = setup();
    store.getState().openTrace(request);
    expect(store.getState().trace).toEqual(request);
    expect(store.getState().bottomPanel).toEqual({ open: true, tab: 'trace' });
  });

  it('clears the trace when a project is created', () => {
    const store = setup();
    store.getState().setTrace(request);
    store.getState().newProject('blank');
    expect(store.getState().trace).toBeNull();
  });

  it('toggles audit rules and stores settings through persistence', () => {
    const store = setup();
    store.getState().toggleAuditRule('no-firewall');
    expect(store.getState().auditDisabled).toEqual(['no-firewall']);
    store.getState().toggleAuditRule('no-firewall');
    expect(store.getState().auditDisabled).toEqual([]);
    store.getState().setLaptopIp('198.51.100.7');
    expect(store.getState().laptopIp).toBe('198.51.100.7');
  });

  it('reads persisted settings on creation', () => {
    const persistence = fakePersistence();
    persistence.setAuditDisabled(['plain-secret']);
    persistence.setLaptopIp('203.0.113.9');
    persistence.setBottomPanel({ open: true, tab: 'reachability' });
    const store = createLabStore({
      random: createCounterRandom(),
      persistence,
      now: () => new Date(0),
    });
    expect(store.getState().auditDisabled).toEqual(['plain-secret']);
    expect(store.getState().laptopIp).toBe('203.0.113.9');
    expect(store.getState().bottomPanel).toEqual({ open: true, tab: 'reachability' });
  });
});

describe('environments', () => {
  const envs = (store: LabStore) => store.getState().project?.graph.environments ?? [];
  const activeName = (store: LabStore): string | undefined =>
    envs(store).find((e) => e.id === store.getState().activeEnvironmentId)?.name;

  function withStaging(): LabStore {
    const store = setup('fullstack');
    store.getState().createEnvironment({
      name: 'staging',
      tier: 'staging',
      cloneFrom: envs(store)[0]?.id ?? null,
      placement: 'none',
    });
    return store;
  }

  it('creates an environment with history, copies layout and switches to it', () => {
    const store = setup('fullstack');
    const production = envs(store)[0];
    const before = store.getState().project?.graph.nodes.length ?? 0;
    store.getState().createEnvironment({
      name: 'staging',
      tier: 'staging',
      cloneFrom: production?.id ?? null,
      placement: 'none',
    });
    const project = store.getState().project;
    expect(project?.graph.nodes).toHaveLength(before * 2);
    expect(Object.keys(project?.layout ?? {})).toHaveLength(before * 2);
    expect(activeName(store)).toBe('staging');
    expect(store.getState().history.past).toHaveLength(1);

    store.getState().undo();
    expect(envs(store)).toHaveLength(1);
    expect(activeName(store)).toBeUndefined();
  });

  it('reports an invalid name without writing history', () => {
    const store = setup('fullstack');
    store.getState().createEnvironment({
      name: 'production',
      tier: 'staging',
      cloneFrom: null,
      placement: 'none',
    });
    expect(envs(store)).toHaveLength(1);
    expect(store.getState().history.past).toHaveLength(0);
    expect(store.getState().toast?.kind).toBe('error');
  });

  it('puts new nodes into the active environment', () => {
    const store = withStaging();
    store.getState().addNode({ kind: 'app' }, { x: 0, y: 0 });
    const added = store.getState().project?.graph.nodes.at(-1);
    expect(added?.environmentId).toBe(store.getState().activeEnvironmentId);
  });

  it('switches environments without history and drops a foreign selection and trace', () => {
    const store = withStaging();
    const graph = store.getState().project?.graph;
    const staging = envs(store)[1];
    const prodNode = graph?.nodes.find((n) => n.environmentId !== staging?.id);
    if (!graph || !staging || !prodNode) throw new Error('Setup failed');
    store.getState().select({ type: 'service', id: prodNode.id });
    store.getState().setTrace({ source: { kind: 'service', nodeId: prodNode.id }, target: 'x:1' });
    const history = store.getState().history;
    store.getState().setActiveEnvironment(staging.id);
    expect(store.getState().history).toBe(history);
    expect(store.getState().selection).toBeNull();
    expect(store.getState().trace).toBeNull();
  });

  it('persists the active environment per project', () => {
    const persistence = fakePersistence();
    const store = createLabStore({
      random: createCounterRandom(),
      persistence,
      now: () => new Date(0),
    });
    store.getState().newProject('fullstack');
    const project = store.getState().project;
    store.getState().createEnvironment({
      name: 'staging',
      tier: 'staging',
      cloneFrom: null,
      placement: 'none',
    });
    expect(persistence.getEnvironmentId(project?.id ?? '')).toBe(
      store.getState().activeEnvironmentId,
    );
  });

  it('renames and removes an environment, and keeps the last one', () => {
    const store = withStaging();
    const staging = envs(store)[1];
    store.getState().renameEnvironment(staging?.id ?? '', 'stage');
    expect(envs(store)[1]?.name).toBe('stage');
    store.getState().removeEnvironment(staging?.id ?? '');
    expect(envs(store)).toHaveLength(1);
    expect(Object.keys(store.getState().project?.layout ?? {})).toHaveLength(
      store.getState().project?.graph.nodes.length ?? -1,
    );
    store.getState().undo();
    expect(envs(store)).toHaveLength(2);

    store.getState().removeEnvironment(staging?.id ?? '');
    store.getState().removeEnvironment(envs(store)[0]?.id ?? '');
    expect(envs(store)).toHaveLength(1);
    expect(store.getState().toast?.kind).toBe('error');
  });

  it('promotes selected changes with history and undoes them', () => {
    const store = withStaging();
    const [production, staging] = envs(store);
    if (!production || !staging) throw new Error('Setup failed');
    store
      .getState()
      .updateNode(
        store
          .getState()
          .project?.graph.nodes.find((n) => n.environmentId === staging.id && n.kind === 'app')
          ?.id ?? '',
        (node) => {
          if (node.kind === 'app') node.replicas = 3;
        },
      );
    const current = store.getState().project;
    if (!current) throw new Error('Setup failed');
    const diff = diffEnvironments(current.graph, staging.id, production.id);
    const change = diff.changes.find((c) => c.field === 'replicas');
    if (!change) throw new Error('Expected a replicas change');
    const pastBefore = store.getState().history.past.length;
    store.getState().promote(staging.id, production.id, [change.id]);
    expect(store.getState().history.past).toHaveLength(pastBefore + 1);
    expect(store.getState().toast?.text).toContain('Promoted 1 change to production');
    const replicas = (): number | undefined => {
      const node = store
        .getState()
        .project?.graph.nodes.find((n) => n.environmentId === production.id && n.kind === 'app');
      return node?.kind === 'app' ? node.replicas : undefined;
    };
    expect(replicas()).toBe(3);
    store.getState().undo();
    expect(replicas()).toBe(1);
  });
});

describe('importCompose', () => {
  const compose =
    'services:\n  api:\n    image: node:22\n    ports: ["3000:3000"]\n  db:\n    image: postgres:16\n';

  it('adds services to the active environment as one undo step, placed right of existing cards', () => {
    const store = setup('node-postgres');
    const before = store.getState().history.past.length;
    const known = new Set(store.getState().project?.graph.nodes.map((n) => n.id));
    const rightmost = Math.max(
      ...Object.values(store.getState().project?.layout ?? {}).map((p) => p.x),
    );
    expect(store.getState().importCompose(compose, null)).toBeNull();
    const project = store.getState().project;
    const imported = project?.graph.nodes.filter((n) => !known.has(n.id)) ?? [];
    expect(imported).toHaveLength(2);
    expect(imported.every((n) => (project?.layout[n.id]?.x ?? 0) > rightmost)).toBe(true);
    expect(store.getState().history.past).toHaveLength(before + 1);
    expect(store.getState().toast?.text).toMatch(/^Imported 2 services/);
    store.getState().undo();
    expect(store.getState().project?.graph.nodes.some((n) => !known.has(n.id))).toBe(false);
  });

  it('returns the error and leaves no history for an invalid file', () => {
    const store = setup();
    const before = store.getState().history.past.length;
    expect(store.getState().importCompose('nope: 1', null)).toMatch(/no services/);
    expect(store.getState().history.past).toHaveLength(before);
  });
});

describe('missions', () => {
  const missionStore = (): { store: LabStore; persistence: Persistence } => {
    const persistence = fakePersistence();
    const store = createLabStore({
      random: createCounterRandom(),
      persistence,
      now: () => new Date(Date.UTC(2026, 0, 1)),
    });
    return { store, persistence };
  };

  it('starts a mission as a new project bound to it, in the mission view', () => {
    const { store } = missionStore();
    store.getState().startMission('first-deploy');
    expect(store.getState().missionId).toBe('first-deploy');
    expect(store.getState().project?.name).toBe('Mission 1: First deploy');
    expect(store.getState().view).toBe('topology');
    store.getState().startMission('staging');
    expect(store.getState().view).toBe('services');
  });

  it('ignores an unknown mission and clears the binding for other projects', () => {
    const { store } = missionStore();
    store.getState().startMission('nope');
    expect(store.getState().project).toBeNull();
    store.getState().startMission('first-deploy');
    store.getState().newProject('blank');
    expect(store.getState().missionId).toBeNull();
  });

  it('restores mission, hints and collapsed state per project', () => {
    const { store } = missionStore();
    store.getState().startMission('first-deploy');
    const first = store.getState().project;
    if (!first) throw new Error('project expected');
    store.getState().revealHint();
    store.getState().setMissionCollapsed(true);
    store.getState().startMission('localhost-trap');
    expect(store.getState().hintsShown).toBe(0);
    expect(store.getState().missionCollapsed).toBe(false);
    store.getState().loadProject(first);
    expect(store.getState().missionId).toBe('first-deploy');
    expect(store.getState().hintsShown).toBe(1);
    expect(store.getState().missionCollapsed).toBe(true);
  });

  it('never reveals more hints than the mission has', () => {
    const { store } = missionStore();
    store.getState().startMission('first-deploy');
    for (let i = 0; i < 10; i += 1) store.getState().revealHint();
    expect(store.getState().hintsShown).toBe(4);
  });

  it('keeps a journal and the starting graph for the mission project', () => {
    const { store, persistence } = missionStore();
    store.getState().recordJournal({ kind: 'command', text: 'ignored', ok: true });
    expect(store.getState().journal).toEqual([]);
    store.getState().startMission('first-deploy');
    const project = store.getState().project;
    if (!project) throw new Error('project expected');
    expect(store.getState().missionStart?.graph).toEqual(project.graph);
    store.getState().revealHint();
    store.getState().recordJournal({ kind: 'command', text: 'laptop$ ls', ok: false });
    expect(store.getState().journal.map((e) => e.kind)).toEqual(['hint', 'command']);
    expect(persistence.getJournal(project.id)).toHaveLength(2);
    store.getState().startMission('localhost-trap');
    expect(store.getState().journal).toEqual([]);
    store.getState().loadProject(project);
    expect(store.getState().journal).toHaveLength(2);
    expect(store.getState().missionStart?.graph).toEqual(project.graph);
  });

  it('fixes the completion time of any mission once', () => {
    const { store, persistence } = missionStore();
    store.getState().startMission('first-deploy');
    const project = store.getState().project;
    if (!project) throw new Error('project expected');
    expect(store.getState().missionCompletedAt).toBeNull();
    store.getState().recordMissionCompleted();
    const completed = store.getState().missionCompletedAt;
    expect(completed).not.toBeNull();
    store.getState().recordMissionCompleted();
    expect(store.getState().missionCompletedAt).toBe(completed);
    expect(persistence.getMissionCompletedAt(project.id)).toBe(completed);
    store.getState().newProject('blank');
    store.getState().recordMissionCompleted();
    expect(store.getState().missionCompletedAt).toBeNull();
  });

  it('drops the debrief records with the project and prunes orphans on init', async () => {
    const { store, persistence } = missionStore();
    store.getState().startMission('first-deploy');
    const project = store.getState().project;
    if (!project) throw new Error('project expected');
    await persistence.saveProject(project);
    persistence.setJournal('orphan', []);
    persistence.setMissionStart('orphan', { at: 1, graph: project.graph });
    await store.getState().init();
    expect(persistence.getMissionStart('orphan')).toBeNull();
    expect(persistence.getMissionStart(project.id)).not.toBeNull();
    await store.getState().deleteProject(project.id);
    expect(persistence.getMissionStart(project.id)).toBeNull();
    expect(persistence.getJournal(project.id)).toEqual([]);
  });

  it('journals a trace with its outcome and skips unparsable requests', () => {
    const { store } = missionStore();
    store.getState().startMission('first-deploy');
    store.getState().setTrace({ source: { kind: 'internet' }, target: 'http://203.0.113.2:3000' });
    store.getState().setTrace({ source: { kind: 'internet' }, target: '' });
    const entries = store.getState().journal;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'trace', ok: false });
  });

  it('records a completion once and persists it', () => {
    const { store, persistence } = missionStore();
    expect(store.getState().recordMissionComplete('first-deploy')).toBe(true);
    expect(store.getState().recordMissionComplete('first-deploy')).toBe(false);
    expect(store.getState().completedMissions).toEqual(['first-deploy']);
    expect(persistence.getCompletedMissions()).toEqual(['first-deploy']);
  });
});

describe('changes base', () => {
  const baseStore = (): LabStore =>
    createLabStore({
      random: createCounterRandom(),
      persistence: fakePersistence(),
      now: () => new Date(2026, 0, 1, 9, 5),
    });

  it('is the opened project, labelled by how it was opened', () => {
    const store = baseStore();
    expect(store.getState().changesBase).toBeNull();
    store.getState().newProject('blank');
    expect(store.getState().changesBase).toMatchObject({ label: 'opened' });
    store.getState().startMission('first-deploy');
    expect(store.getState().changesBase?.label).toBe('mission start');
    expect(store.getState().changesBase?.project).toBe(store.getState().project);
  });

  it('keeps the old project while editing and moves on reset', () => {
    const store = baseStore();
    store.getState().newProject('blank');
    const opened = store.getState().project;
    store.getState().addNode({ kind: 'app' }, { x: 0, y: 0 });
    expect(store.getState().project).not.toBe(opened);
    expect(store.getState().changesBase?.project).toBe(opened);
    store.getState().resetChangesBase();
    expect(store.getState().changesBase).toEqual({
      project: store.getState().project,
      label: 'baseline set at 09:05',
    });
  });
});

describe('incidents', () => {
  const incidentStore = (): { store: LabStore; persistence: Persistence } => {
    const persistence = fakePersistence();
    let tick = 0;
    const store = createLabStore({
      random: createCounterRandom(),
      persistence,
      now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, (tick += 10))),
    });
    return { store, persistence };
  };

  it('starts an incident from its id and records when it started', () => {
    const { store, persistence } = incidentStore();
    store.getState().startMission('incident:k3x9a-2');
    const state = store.getState();
    expect(state.missionId).toBe('incident:k3x9a-2');
    expect(state.project?.name).toBe('Incident k3x9a-2');
    expect(state.incidentStartedAt).not.toBeNull();
    expect(state.project && persistence.getIncidentStarted(state.project.id)).toBe(
      state.incidentStartedAt,
    );
    expect(state.missionCompletedAt).toBeNull();
  });

  it('ignores an invalid incident id', () => {
    const { store } = incidentStore();
    store.getState().startMission('incident:nope');
    expect(store.getState().project).toBeNull();
  });

  it('fixes the solve time once and restores both times when the project reopens', () => {
    const { store } = incidentStore();
    store.getState().startMission('incident:k3x9a-2');
    const incident = store.getState().project;
    if (!incident) throw new Error('project expected');
    const started = store.getState().incidentStartedAt;
    store.getState().recordMissionCompleted();
    const solved = store.getState().missionCompletedAt;
    expect(solved).toBeGreaterThan(started ?? 0);
    store.getState().recordMissionCompleted();
    expect(store.getState().missionCompletedAt).toBe(solved);

    store.getState().newProject('blank');
    expect(store.getState().incidentStartedAt).toBeNull();
    store.getState().loadProject(incident);
    expect(store.getState().incidentStartedAt).toBe(started);
    expect(store.getState().missionCompletedAt).toBe(solved);
  });

  it('does not count an incident as a completed mission', () => {
    const { store } = incidentStore();
    store.getState().startMission('incident:k3x9a-1');
    expect(store.getState().completedMissions).toEqual([]);
  });
});

describe('diagnose first', () => {
  const diagnoseStore = (): { store: LabStore; persistence: Persistence } => {
    const persistence = fakePersistence();
    const store = createLabStore({
      random: createCounterRandom(),
      persistence,
      now: () => new Date(Date.UTC(2026, 0, 1)),
    });
    return { store, persistence };
  };

  it('is on for incidents and off for missions', () => {
    const { store } = diagnoseStore();
    store.getState().startMission('first-deploy');
    expect(store.getState().diagnosis.enabled).toBe(false);
    store.getState().startMission('incident:k3x9a-2');
    expect(store.getState().diagnosis.enabled).toBe(true);
    store.getState().newProject('blank');
    expect(store.getState().diagnosis.enabled).toBe(false);
  });

  it('tracks guesses, the audit and the toggle per project and restores them', () => {
    const { store, persistence } = diagnoseStore();
    store.getState().startMission('incident:k3x9a-2');
    const incident = store.getState().project;
    if (!incident) throw new Error('project expected');
    store.getState().guessLayer('k', 'passes');
    store.getState().guessLayer('j', 'correct');
    store.getState().showAudit();
    expect(store.getState().diagnosis).toMatchObject({
      wrong: 1,
      auditShown: true,
      diagnosed: ['j'],
      attempts: { k: 1 },
    });
    expect(persistence.getDiagnosis(incident.id, false)).toEqual(store.getState().diagnosis);
    store.getState().setDiagnoseEnabled(false);
    store.getState().startMission('first-deploy');
    expect(store.getState().diagnosis.wrong).toBe(0);
    store.getState().loadProject(incident);
    expect(store.getState().diagnosis).toMatchObject({ enabled: false, wrong: 1 });
  });

  it('ignores diagnosis changes when nothing is open', () => {
    const { store } = diagnoseStore();
    store.getState().newProject('blank');
    store.getState().guessLayer('k', 'passes');
    store.getState().showAudit();
    expect(store.getState().diagnosis.wrong).toBe(0);
    expect(store.getState().diagnosis.auditShown).toBe(false);
  });

  it('keeps the best score only when diagnose first is on', () => {
    const { store, persistence } = diagnoseStore();
    store.getState().startMission('first-deploy');
    store.getState().recordBestScore();
    expect(store.getState().bestScores).toEqual({});
    store.getState().setDiagnoseEnabled(true);
    store.getState().guessLayer('k', 'unreached');
    store.getState().revealHint();
    store.getState().recordBestScore();
    expect(store.getState().bestScores).toEqual({ 'first-deploy': 75 });
    expect(persistence.getBestScores()).toEqual({ 'first-deploy': 75 });
  });

  it('shows a toast with an action', () => {
    const { store } = diagnoseStore();
    let ran = false;
    store.getState().showToast('info', 'Goal done', {
      label: 'See file changes',
      run: () => {
        ran = true;
      },
    });
    store.getState().toast?.action?.run();
    expect(ran).toBe(true);
    expect(store.getState().toast?.action?.label).toBe('See file changes');
  });
});
