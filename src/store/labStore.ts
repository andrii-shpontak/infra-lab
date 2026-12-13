import { applyPatches, current, enablePatches, produceWithPatches, type Patch } from 'immer';
import { createStore, type StoreApi } from 'zustand/vanilla';
import {
  addHost as addHostToGraph,
  addNetwork as addNetworkToGraph,
  addEnvironment as addEnvironmentToGraph,
  addNode as addNodeToGraph,
  attachHost as attachHostToNetwork,
  connect as connectNodes,
  createDnsZone,
  createDockerNetwork,
  createHost,
  createKubernetesCluster,
  createLoadBalancer,
  createManagedDatabase,
  createNode,
  importCompose as importComposeIntoGraph,
  importProxyConfig as importProxyConfigIntoGraph,
  createPrivateNetwork,
  deriveEdges,
  detachHost as detachHostFromNetwork,
  disconnect as disconnectNodes,
  duplicateNode as duplicateNodeInGraph,
  nodesIn,
  parseProject,
  promoteChanges,
  placeService as placeServiceOnHost,
  removeDockerNetwork as removeDockerNetworkFromHost,
  removeEnvironment as removeEnvironmentFromGraph,
  removeHost as removeHostFromGraph,
  removeNetwork as removeNetworkFromGraph,
  removeNode as removeNodeFromGraph,
  renameEnvironment as renameEnvironmentInGraph,
  renameHost as renameHostInGraph,
  renameNetwork as renameNetworkInGraph,
  renameNode as renameNodeInGraph,
  setInterfaceSubnet as setInterfaceSubnetInGraph,
  unplaceService as unplaceServiceFromHost,
  type CreatedEnvironment,
  type DependencyEdge,
  type DnsProvider,
  type DnsZone,
  type EnvironmentId,
  type Host,
  type HostId,
  type HostProvider,
  type InfraNode,
  type KubernetesCluster,
  type NetworkPolicy,
  type PrivateNetwork,
  type TraceRequest,
  type LabProject,
  type NewEnvironmentSpec,
  type NewNodeSpec,
  type NodeId,
  type OperationResult,
  type Position,
  type ProxyImportEngine,
  type Random,
} from '../engine';
import { findMission } from '../content/missions/registry';
import { appendJournal, type JournalEntry } from '../engine/missions/debrief';
import {
  applyGuess,
  initialDiagnosis,
  scoreOf,
  withBestScore,
  type DiagnosisState,
  type GuessKind,
} from '../ui/missions/diagnosis';
import { PROJECT_TEMPLATES, type ProjectTemplate } from '../content/templates';
import { nextHintCount, startingView, traceJournalEntry, withCompleted } from './missionState';
import { resolveEnvironment } from './environment';
import { importPositions } from './importLayout';
import type { BottomPanelState, MissionStart, Persistence, ProjectSummary } from './persistence';

enablePatches();

export const HISTORY_LIMIT = 100;
const TOAST_MS = 4000;
const OVERLAP_STEP = 32;

export interface PatchPair {
  label: string;
  patches: Patch[];
  inverse: Patch[];
}

export interface History {
  past: PatchPair[];
  future: PatchPair[];
}

export interface Toast {
  kind: 'info' | 'error';
  text: string;
  action?: { label: string; run(): void };
}

export interface LabDeps {
  random: Random;
  persistence: Persistence;
  now: () => Date;
}

export type View = 'services' | 'topology' | 'config';

export interface Selection {
  type: 'service' | 'host' | 'network' | 'dnsZone' | 'edge';
  id: string;
}

export interface ChangesBase {
  project: LabProject;
  label: string;
}

export interface LabState {
  project: LabProject | null;
  view: View;
  selection: Selection | null;
  history: History;
  toast: Toast | null;
  /** UI state outside undo history; the result is recomputed from the live graph. */
  trace: TraceRequest | null;
  bottomPanel: BottomPanelState;
  auditDisabled: string[];
  laptopIp: string;
  /** Not part of history; may name an environment that no longer exists, so read it through `resolveEnvironment`. */
  activeEnvironmentId: EnvironmentId | null;
  /** The mission the open project was created from, if any. */
  missionId: string | null;
  hintsShown: number;
  missionCollapsed: boolean;
  /** Epoch milliseconds; set only while the open project is a generated incident. */
  incidentStartedAt: number | null;
  /** Epoch milliseconds of the first completion, kept so the duration stops when the work does. */
  missionCompletedAt: number | null;
  completedMissions: readonly string[];
  diagnosis: DiagnosisState;
  /** Best diagnose-first score per mission or incident id. */
  bestScores: Readonly<Record<string, number>>;
  /** What the open mission did so far, newest last; empty outside missions. */
  journal: readonly JournalEntry[];
  missionStart: MissionStart | null;
  /** In memory only: the Changes tab diffs the generated files against this project. */
  changesBase: ChangesBase | null;
  /** False until the last-opened project has been looked up, so the template dialog does not flash. */
  ready: boolean;

  init(): Promise<void>;
  addNode(spec: NewNodeSpec, position: Position): void;
  removeNode(id: NodeId): void;
  /** Copies a service as one undo step and selects the copy; the copy is not placed on a server. */
  duplicateNode(id: NodeId): void;
  renameNode(id: NodeId, name: string): void;
  updateNode(id: NodeId, recipe: (node: InfraNode) => void): void;
  connect(sourceId: NodeId, targetId: NodeId): void;
  disconnect(edge: DependencyEdge): void;
  moveNode(id: NodeId, position: Position): void;
  select(selection: Selection | null): void;
  setView(view: View): void;
  setActiveEnvironment(id: EnvironmentId): void;
  createEnvironment(spec: NewEnvironmentSpec): void;
  renameEnvironment(id: EnvironmentId, name: string): void;
  removeEnvironment(id: EnvironmentId): void;
  promote(sourceId: EnvironmentId, targetId: EnvironmentId, changeIds: string[]): void;
  /** Adds the services of a compose file to the active environment as one undo step; returns the error text on failure. */
  importCompose(yamlText: string, hostId: HostId | null): string | null;
  /** Adds one proxy built from a Caddyfile or nginx.conf (plus stand-in apps for unknown upstreams) as one undo step; returns the error text on failure. */
  importProxyConfig(engine: ProxyImportEngine, text: string, hostId: HostId | null): string | null;
  setTrace(request: TraceRequest | null): void;
  /** Makes the current project the point the Changes tab compares against. */
  resetChangesBase(): void;
  openTrace(request: TraceRequest): void;
  setBottomPanel(patch: Partial<BottomPanelState>): void;
  toggleAuditRule(id: string): void;
  setLaptopIp(ip: string): void;
  addHost(provider: HostProvider): void;
  /** An ALB or RDS instance in the first AWS VPC; shows the reason as a toast when there is no suitable VPC. */
  addManagedHost(kind: 'managed-database' | 'load-balancer'): void;
  addCluster(distribution: KubernetesCluster['distribution']): void;
  updateNetworkPolicies(recipe: (policies: NetworkPolicy[]) => void): void;
  removeHost(id: HostId): void;
  renameHost(id: HostId, name: string): void;
  updateHost(id: HostId, recipe: (host: Host) => void): void;
  addPrivateNetwork(kind: PrivateNetwork['kind'], provider: HostProvider | null): void;
  removeNetwork(id: string): void;
  renameNetwork(id: string, name: string): void;
  updateNetwork(id: string, recipe: (network: PrivateNetwork) => void): void;
  attachHost(hostId: HostId, networkId: string, subnetId?: string): void;
  setInterfaceSubnet(
    hostId: HostId,
    networkId: string,
    currentSubnetId: string | null,
    subnetId: string,
  ): void;
  detachHost(hostId: HostId, networkId: string): void;
  addDnsZone(provider: DnsProvider): void;
  removeDnsZone(id: string): void;
  updateDnsZone(id: string, recipe: (zone: DnsZone) => void): void;
  placeService(nodeId: NodeId, hostId: HostId): void;
  unplaceService(nodeId: NodeId): void;
  addDockerNetwork(hostId: HostId): void;
  removeDockerNetwork(hostId: HostId, dockerNetworkId: string): void;
  undo(): void;
  redo(): void;
  loadProject(project: LabProject): void;
  newProject(templateId: ProjectTemplate['id']): void;
  startMission(id: string): void;
  revealHint(): void;
  /** Does nothing outside a mission; the time is filled in here. */
  recordJournal(entry: Omit<JournalEntry, 'at'>): void;
  setMissionCollapsed(collapsed: boolean): void;
  /** Fixes the solve time of the open incident the first time it is complete; later calls change nothing. */
  recordMissionCompleted(): void;
  /** Returns true only the first time a mission is recorded as completed. */
  recordMissionComplete(id: string): boolean;
  setDiagnoseEnabled(enabled: boolean): void;
  guessLayer(key: string, kind: GuessKind): void;
  showAudit(): void;
  /** Keeps the best score of the open mission; does nothing when diagnose first is off. */
  recordBestScore(): void;
  openProject(id: string): Promise<void>;
  deleteProject(id: string): Promise<void>;
  listProjects(): Promise<ProjectSummary[]>;
  importProject(text: string): Promise<void>;
  renameProject(name: string): void;
  showToast(kind: Toast['kind'], text: string, action?: Toast['action']): void;
  dismissToast(): void;
}

export type LabStore = StoreApi<LabState>;

const EMPTY_HISTORY: History = { past: [], future: [] };

const MAX_PROMOTE_NOTES = 3;

const plural = (count: number, word: string): string =>
  `${String(count)} ${word}${count === 1 ? '' : 's'}`;

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : 'Something went wrong.';

function freePosition(layout: LabProject['layout'], wanted: Position): Position {
  const taken = Object.values(layout);
  let position = wanted;
  while (
    taken.some(
      (p) => Math.abs(p.x - position.x) < OVERLAP_STEP && Math.abs(p.y - position.y) < OVERLAP_STEP,
    )
  ) {
    position = { x: position.x + OVERLAP_STEP, y: position.y + OVERLAP_STEP };
  }
  return position;
}

export function createLabStore(deps: LabDeps): LabStore {
  const { random, persistence, now } = deps;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;

  return createStore<LabState>()((set, get) => {
    // Selection is not part of history, so undo/redo and removals can leave it pointing at
    // something that no longer exists.
    const reconcile = (project: LabProject | null): Pick<LabState, 'selection'> => {
      const { selection } = get();
      if (!project || !selection) return { selection: null };
      const { graph } = project;
      const alive = (() => {
        switch (selection.type) {
          case 'service':
            return graph.nodes.some((n) => n.id === selection.id);
          case 'host':
            return graph.hosts.some((h) => h.id === selection.id);
          case 'network':
            return graph.networks.some((n) => n.id === selection.id);
          case 'dnsZone':
            return graph.dnsZones.some((z) => z.id === selection.id);
          case 'edge':
            return deriveEdges(graph).some((e) => e.id === selection.id);
        }
      })();
      return { selection: alive ? selection : null };
    };

    const showToast = (kind: Toast['kind'], text: string, action?: Toast['action']): void => {
      clearTimeout(toastTimer);
      set({ toast: action ? { kind, text, action } : { kind, text } });
      toastTimer = setTimeout(
        () => {
          set({ toast: null });
        },
        action ? TOAST_MS * 2 : TOAST_MS,
      );
    };

    const commit = (
      label: string,
      recipe: (draft: LabProject) => void,
      accept: () => boolean = () => true,
    ): boolean => {
      const { project, history } = get();
      if (!project) return false;
      const [next, patches, inverse] = produceWithPatches(project, recipe);
      if (!accept() || patches.length === 0) return false;
      const stamp = now().toISOString();
      const [stamped, stampPatches, stampInverse] = produceWithPatches(next, (draft) => {
        draft.updatedAt = stamp;
      });
      set({
        project: stamped,
        history: {
          past: [
            ...history.past,
            {
              label,
              patches: [...patches, ...stampPatches],
              inverse: [...stampInverse, ...inverse],
            },
          ].slice(-HISTORY_LIMIT),
          future: [],
        },
        ...reconcile(stamped),
      });
      return true;
    };

    // A failed operation must not leave an empty undo step, and its reason is shown as a toast.
    const commitOperation = (
      label: string,
      recipe: (draft: LabProject) => OperationResult,
    ): void => {
      const holder: { result: OperationResult } = {
        result: { ok: false, reason: 'No project is open.' },
      };
      commit(
        label,
        (draft) => {
          holder.result = recipe(draft);
        },
        () => holder.result.ok,
      );
      const { result } = holder;
      showToast(result.ok ? 'info' : 'error', result.ok ? result.message : result.reason);
    };

    const activeId = (): EnvironmentId =>
      resolveEnvironment(get().project?.graph, get().activeEnvironmentId)?.id ?? '';

    const activate = (id: EnvironmentId): void => {
      const { project, selection, trace } = get();
      if (!project) return;
      persistence.setEnvironmentId(project.id, id);
      const inOtherEnvironment = (nodeId: string): boolean =>
        project.graph.nodes.some((n) => n.id === nodeId && n.environmentId !== id);
      set({
        activeEnvironmentId: id,
        selection:
          selection?.type === 'service' && inOtherEnvironment(selection.id) ? null : selection,
        trace:
          trace?.source.kind === 'service' && inOtherEnvironment(trace.source.nodeId)
            ? null
            : trace,
      });
    };

    const open = (project: LabProject): void => {
      persistence.setLastProjectId(project.id);
      const storedMission = persistence.getMissionId(project.id);
      const restored = findMission(storedMission);
      const missionId = restored === null ? null : storedMission;
      const isIncident = restored?.incident !== undefined;
      set({
        missionId,
        incidentStartedAt: isIncident ? persistence.getIncidentStarted(project.id) : null,
        missionCompletedAt:
          missionId === null ? null : persistence.getMissionCompletedAt(project.id),
        hintsShown: missionId === null ? 0 : persistence.getMissionHints(project.id),
        missionCollapsed: missionId === null ? false : persistence.getMissionCollapsed(project.id),
        diagnosis:
          missionId === null
            ? initialDiagnosis(false)
            : persistence.getDiagnosis(project.id, isIncident),
        journal: missionId === null ? [] : persistence.getJournal(project.id),
        missionStart: missionId === null ? null : persistence.getMissionStart(project.id),
        project,
        changesBase: { project, label: missionId === null ? 'opened' : 'mission start' },
        history: EMPTY_HISTORY,
        selection: null,
        trace: null,
        activeEnvironmentId: persistence.getEnvironmentId(project.id),
      });
    };

    const recordTrace = (request: TraceRequest | null): void => {
      const { project, missionId } = get();
      if (!project || missionId === null || request === null) return;
      const entry = traceJournalEntry(project.graph, request);
      if (entry) get().recordJournal(entry);
    };

    const travel = (from: 'past' | 'future'): void => {
      const { project, history } = get();
      if (!project) return;
      const stack = history[from];
      const entry = stack[stack.length - 1];
      if (!entry) return;
      const restored = applyPatches(project, from === 'past' ? entry.inverse : entry.patches);
      const rest = stack.slice(0, -1);
      set({
        project: restored,
        history:
          from === 'past'
            ? { past: rest, future: [...history.future, entry] }
            : { past: [...history.past, entry], future: rest },
        ...reconcile(restored),
      });
    };

    return {
      project: null,
      view: persistence.getView(),
      trace: null,
      bottomPanel: persistence.getBottomPanel(),
      auditDisabled: persistence.getAuditDisabled(),
      laptopIp: persistence.getLaptopIp(),
      activeEnvironmentId: null,
      missionId: null,
      hintsShown: 0,
      missionCollapsed: false,
      incidentStartedAt: null,
      missionCompletedAt: null,
      completedMissions: persistence.getCompletedMissions(),
      diagnosis: initialDiagnosis(false),
      bestScores: persistence.getBestScores(),
      journal: [],
      missionStart: null,
      changesBase: null,
      selection: null,
      history: EMPTY_HISTORY,
      toast: null,
      ready: false,

      async init() {
        try {
          const id = persistence.getLastProjectId();
          const project = id === null ? null : await persistence.loadProject(id);
          if (project) open(project);
          const projects = await persistence.listProjects();
          persistence.pruneMissionRecords(projects.map((summary) => summary.id));
        } catch (error) {
          showToast('error', errorText(error));
        } finally {
          set({ ready: true });
        }
      },

      addNode(spec, position) {
        const { project } = get();
        if (!project) return;
        const node = createNode(spec, project.graph, random, activeId());
        const placed = freePosition(project.layout, position);
        const added = commit(`Add ${node.name}`, (draft) => {
          addNodeToGraph(draft.graph, node);
          draft.layout[node.id] = placed;
        });
        if (added) set({ selection: { type: 'service', id: node.id } });
      },

      removeNode(id) {
        commit('Delete service', (draft) => {
          removeNodeFromGraph(draft.graph, id);
          Reflect.deleteProperty(draft.layout, id);
        });
      },

      duplicateNode(id) {
        const holder: { copyId: NodeId | null } = { copyId: null };
        commit(
          'Duplicate service',
          (draft) => {
            // duplicateNode clones the node, and structuredClone throws on an immer draft.
            const graph = structuredClone(current(draft.graph));
            const copyId = duplicateNodeInGraph(graph, id, random);
            holder.copyId = copyId;
            draft.graph = graph;
            const origin = draft.layout[id] ?? { x: 0, y: 0 };
            draft.layout[copyId] = freePosition(draft.layout, { x: origin.x, y: origin.y + 160 });
          },
          () => holder.copyId !== null,
        );
        if (holder.copyId !== null) set({ selection: { type: 'service', id: holder.copyId } });
      },

      renameNode(id, name) {
        commitOperation('Rename service', (draft) => renameNodeInGraph(draft.graph, id, name));
      },

      updateNode(id, recipe) {
        commit('Edit service', (draft) => {
          const node = draft.graph.nodes.find((n) => n.id === id);
          if (node) recipe(node);
        });
      },

      connect(sourceId, targetId) {
        commitOperation('Connect services', (draft) =>
          connectNodes(draft.graph, sourceId, targetId, random),
        );
      },

      disconnect(edge) {
        commitOperation('Disconnect services', (draft) => disconnectNodes(draft.graph, edge));
      },

      moveNode(id, position) {
        const current = get().project?.layout[id];
        if (current?.x === position.x && current.y === position.y) return;
        commit('Move service', (draft) => {
          draft.layout[id] = position;
        });
      },

      select(selection) {
        set({ selection });
      },

      setView(view) {
        persistence.setView(view);
        set({ view });
      },

      setActiveEnvironment(id) {
        if (get().project?.graph.environments.some((e) => e.id === id)) activate(id);
      },

      createEnvironment(spec) {
        const holder: { created: CreatedEnvironment | null; error: string | null } = {
          created: null,
          error: null,
        };
        const done = commit(
          `Add environment ${spec.name}`,
          (draft) => {
            // The engine mutates its graph and clones with structuredClone, so it gets a plain unfrozen copy, not a draft.
            const graph = structuredClone(current(draft.graph));
            const result = addEnvironmentToGraph(graph, spec, random);
            if ('error' in result) {
              holder.error = result.error;
              return;
            }
            holder.created = result;
            draft.graph = graph;
            for (const [from, to] of result.nodeIdMap) {
              const position = draft.layout[from];
              if (position) draft.layout[to] = { ...position };
            }
          },
          () => holder.created !== null,
        );
        if (done && holder.created) activate(holder.created.environmentId);
        else showToast('error', holder.error ?? 'No project is open.');
      },

      renameEnvironment(id, name) {
        commitOperation('Rename environment', (draft) =>
          renameEnvironmentInGraph(draft.graph, id, name),
        );
      },

      removeEnvironment(id) {
        commitOperation('Delete environment', (draft) => {
          const removed = nodesIn(draft.graph, id).map((n) => n.id);
          const result = removeEnvironmentFromGraph(draft.graph, id);
          if (result.ok) for (const nodeId of removed) Reflect.deleteProperty(draft.layout, nodeId);
          return result;
        });
      },

      promote(sourceId, targetId, changeIds) {
        const holder: { applied: number; notes: string[] } = { applied: 0, notes: [] };
        const targetName = get().project?.graph.environments.find((e) => e.id === targetId)?.name;
        const done = commit(
          `Promote to ${targetName ?? 'environment'}`,
          (draft) => {
            const graph = structuredClone(current(draft.graph));
            const known = new Set(graph.nodes.map((n) => n.id));
            const result = promoteChanges(graph, sourceId, targetId, changeIds, random);
            holder.applied = result.applied;
            holder.notes = result.notes;
            draft.graph = graph;
            // Created services get the position of their namesake in the source environment.
            for (const node of draft.graph.nodes) {
              if (known.has(node.id) || node.environmentId !== targetId) continue;
              const twin = draft.graph.nodes.find(
                (n) => n.environmentId === sourceId && n.name === node.name,
              );
              const wanted = (twin && draft.layout[twin.id]) ?? { x: 0, y: 0 };
              draft.layout[node.id] = freePosition(draft.layout, wanted);
            }
          },
          () => holder.applied > 0,
        );
        if (!done) {
          showToast('info', 'Nothing was promoted.');
          return;
        }
        const notes = holder.notes.slice(0, MAX_PROMOTE_NOTES);
        showToast(
          'info',
          [
            `Promoted ${plural(holder.applied, 'change')} to ${targetName ?? 'the environment'}`,
            ...notes,
          ].join('\n'),
        );
      },

      importCompose(yamlText, hostId) {
        const holder: { nodeIds: NodeId[]; notes: string[]; error: string | null } = {
          nodeIds: [],
          notes: [],
          error: null,
        };
        const environmentId = activeId();
        const done = commit(
          'Import docker-compose.yml',
          (draft) => {
            const graph = structuredClone(current(draft.graph));
            const result = importComposeIntoGraph(
              graph,
              yamlText,
              environmentId,
              { hostId },
              random,
            );
            if ('error' in result) {
              holder.error = result.error;
              return;
            }
            holder.nodeIds = result.nodeIds;
            holder.notes = result.notes;
            draft.graph = graph;
            const kinds = result.nodeIds.map(
              (id) => graph.nodes.find((node) => node.id === id)?.kind ?? 'app',
            );
            const spots = importPositions(Object.values(draft.layout), kinds);
            result.nodeIds.forEach((id, index) => {
              const spot = spots[index];
              if (spot) draft.layout[id] = spot;
            });
          },
          () => holder.error === null && holder.nodeIds.length > 0,
        );
        if (!done) return holder.error ?? 'Nothing was imported.';
        const count = plural(holder.nodeIds.length, 'service');
        showToast(
          'info',
          holder.notes.length === 0
            ? `Imported ${count}.`
            : `Imported ${count}. ${plural(holder.notes.length, 'note')} about what was skipped or guessed.`,
        );
        return null;
      },

      importProxyConfig(engine, text, hostId) {
        const holder: { nodeIds: NodeId[]; notes: string[]; routes: number; error: string | null } =
          { nodeIds: [], notes: [], routes: 0, error: null };
        const environmentId = activeId();
        const done = commit(
          engine === 'caddy' ? 'Import Caddyfile' : 'Import nginx.conf',
          (draft) => {
            const graph = structuredClone(current(draft.graph));
            const result = importProxyConfigIntoGraph(
              graph,
              text,
              { engine, hostId, environmentId },
              random,
            );
            if ('error' in result) {
              holder.error = result.error;
              return;
            }
            holder.nodeIds = result.nodeIds;
            holder.notes = result.notes;
            const proxy = graph.nodes.find((node) => node.id === result.nodeIds[0]);
            holder.routes = proxy?.kind === 'proxy' ? proxy.routes.length : 0;
            draft.graph = graph;
            const kinds = result.nodeIds.map(
              (id) => graph.nodes.find((node) => node.id === id)?.kind ?? 'app',
            );
            const spots = importPositions(Object.values(draft.layout), kinds);
            result.nodeIds.forEach((id, index) => {
              const spot = spots[index];
              if (spot) draft.layout[id] = spot;
            });
          },
          () => holder.error === null && holder.nodeIds.length > 0,
        );
        if (!done) return holder.error ?? 'Nothing was imported.';
        const imported = `Imported a proxy with ${plural(holder.routes, 'route')}.`;
        showToast(
          'info',
          holder.notes.length === 0
            ? imported
            : `${imported} ${plural(holder.notes.length, 'note')} about what was skipped or guessed.`,
        );
        return null;
      },

      setTrace(request) {
        set({ trace: request });
        recordTrace(request);
      },

      resetChangesBase() {
        const { project } = get();
        if (!project) return;
        const time = now().toTimeString().slice(0, 5);
        set({ changesBase: { project, label: `baseline set at ${time}` } });
      },

      openTrace(request) {
        const bottomPanel: BottomPanelState = { open: true, tab: 'trace' };
        persistence.setBottomPanel(bottomPanel);
        set({ trace: request, bottomPanel });
        recordTrace(request);
      },

      setBottomPanel(patch) {
        const bottomPanel = { ...get().bottomPanel, ...patch };
        persistence.setBottomPanel(bottomPanel);
        set({ bottomPanel });
      },

      toggleAuditRule(id) {
        const { auditDisabled } = get();
        const next = auditDisabled.includes(id)
          ? auditDisabled.filter((rule) => rule !== id)
          : [...auditDisabled, id];
        persistence.setAuditDisabled(next);
        set({ auditDisabled: next });
      },

      setLaptopIp(ip) {
        persistence.setLaptopIp(ip);
        set({ laptopIp: ip });
      },

      addHost(provider) {
        const { project } = get();
        if (!project) return;
        const host = createHost(provider, project.graph, random);
        const added = commit(`Add ${host.name}`, (draft) => {
          addHostToGraph(draft.graph, host);
        });
        if (added) set({ selection: { type: 'host', id: host.id } });
      },

      addManagedHost(kind) {
        const { project } = get();
        if (!project) return;
        let host: Host;
        try {
          host =
            kind === 'load-balancer'
              ? createLoadBalancer(project.graph, random)
              : createManagedDatabase(project.graph, random);
        } catch (error) {
          showToast('error', errorText(error));
          return;
        }
        const added = commit(`Add ${host.name}`, (draft) => {
          addHostToGraph(draft.graph, host);
        });
        if (added) set({ selection: { type: 'host', id: host.id } });
      },

      addCluster(distribution) {
        const { project } = get();
        if (!project) return;
        const host = createKubernetesCluster(distribution, project.graph, random);
        const added = commit(`Add ${host.name}`, (draft) => {
          addHostToGraph(draft.graph, host);
        });
        if (added) set({ selection: { type: 'host', id: host.id } });
      },

      updateNetworkPolicies(recipe) {
        commit('Edit network policies', (draft) => {
          recipe(draft.graph.networkPolicies);
        });
      },

      removeHost(id) {
        commit('Delete server', (draft) => {
          removeHostFromGraph(draft.graph, id);
        });
      },

      renameHost(id, name) {
        commitOperation('Rename server', (draft) => renameHostInGraph(draft.graph, id, name));
      },

      updateHost(id, recipe) {
        commit('Edit server', (draft) => {
          const host = draft.graph.hosts.find((h) => h.id === id);
          if (host) recipe(host);
        });
      },

      addPrivateNetwork(kind, provider) {
        const { project } = get();
        if (!project) return;
        const network = createPrivateNetwork(kind, provider, project.graph, random);
        const added = commit(`Add ${network.name}`, (draft) => {
          addNetworkToGraph(draft.graph, network);
        });
        if (added) set({ selection: { type: 'network', id: network.id } });
      },

      removeNetwork(id) {
        commit('Delete network', (draft) => {
          removeNetworkFromGraph(draft.graph, id);
        });
      },

      renameNetwork(id, name) {
        commitOperation('Rename network', (draft) => renameNetworkInGraph(draft.graph, id, name));
      },

      updateNetwork(id, recipe) {
        commit('Edit network', (draft) => {
          const network = draft.graph.networks.find((n) => n.id === id);
          if (network) recipe(network);
        });
      },

      attachHost(hostId, networkId, subnetId) {
        commitOperation('Join network', (draft) =>
          attachHostToNetwork(draft.graph, hostId, networkId, subnetId),
        );
      },

      setInterfaceSubnet(hostId, networkId, currentSubnetId, subnetId) {
        commitOperation('Change subnet', (draft) =>
          setInterfaceSubnetInGraph(draft.graph, hostId, networkId, currentSubnetId, subnetId),
        );
      },

      detachHost(hostId, networkId) {
        commitOperation('Leave network', (draft) =>
          detachHostFromNetwork(draft.graph, hostId, networkId),
        );
      },

      addDnsZone(provider) {
        const { project } = get();
        if (!project) return;
        const zone = createDnsZone(provider, project.graph, random);
        const added = commit(`Add ${zone.domain}`, (draft) => {
          draft.graph.dnsZones.push(zone);
        });
        if (added) set({ selection: { type: 'dnsZone', id: zone.id } });
      },

      removeDnsZone(id) {
        commit('Delete DNS zone', (draft) => {
          draft.graph.dnsZones = draft.graph.dnsZones.filter((z) => z.id !== id);
        });
      },

      updateDnsZone(id, recipe) {
        commit('Edit DNS zone', (draft) => {
          const zone = draft.graph.dnsZones.find((z) => z.id === id);
          if (zone) recipe(zone);
        });
      },

      placeService(nodeId, hostId) {
        commitOperation('Place service', (draft) =>
          placeServiceOnHost(draft.graph, nodeId, hostId),
        );
      },

      unplaceService(nodeId) {
        commitOperation('Unplace service', (draft) => unplaceServiceFromHost(draft.graph, nodeId));
      },

      addDockerNetwork(hostId) {
        const host = get().project?.graph.hosts.find((h) => h.id === hostId);
        if (!host) return;
        const network = createDockerNetwork(host, random);
        commit('Add Docker network', (draft) => {
          draft.graph.hosts.find((h) => h.id === hostId)?.dockerNetworks.push(network);
        });
      },

      removeDockerNetwork(hostId, dockerNetworkId) {
        commitOperation('Delete Docker network', (draft) =>
          removeDockerNetworkFromHost(draft.graph, hostId, dockerNetworkId),
        );
      },

      undo: () => {
        travel('past');
      },
      redo: () => {
        travel('future');
      },

      loadProject: open,

      newProject(templateId) {
        const template = PROJECT_TEMPLATES.find((t) => t.id === templateId);
        if (!template) return;
        open(template.build(random, now()));
      },

      startMission(id) {
        const mission = findMission(id);
        if (!mission) return;
        const project = mission.build(random, now());
        persistence.setMissionId(project.id, mission.id);
        persistence.setMissionStart(project.id, { at: now().getTime(), graph: project.graph });
        persistence.setJournal(project.id, []);
        if (mission.incident !== undefined)
          persistence.setIncidentStarted(project.id, now().getTime());
        open(project);
        const view = startingView(mission);
        persistence.setView(view);
        set({ view });
      },

      revealHint() {
        const { project, missionId, hintsShown } = get();
        const mission = findMission(missionId);
        if (!project || !mission) return;
        const next = nextHintCount(hintsShown, mission.hints.length);
        if (next === hintsShown) return;
        persistence.setMissionHints(project.id, next);
        set({ hintsShown: next });
        get().recordJournal({
          kind: 'hint',
          text: `Hint ${String(next)} of ${String(mission.hints.length)}`,
          ok: true,
        });
      },

      recordJournal(entry) {
        const { project, missionId, journal } = get();
        if (!project || missionId === null) return;
        const next = appendJournal(journal, { ...entry, at: now().getTime() });
        persistence.setJournal(project.id, next);
        set({ journal: next });
      },

      setMissionCollapsed(collapsed) {
        const { project, missionId } = get();
        if (!project || missionId === null) return;
        persistence.setMissionCollapsed(project.id, collapsed);
        set({ missionCollapsed: collapsed });
      },

      recordMissionCompleted() {
        const { project, missionId, missionCompletedAt } = get();
        if (!project || missionId === null || missionCompletedAt !== null) return;
        const completedAt = now().getTime();
        persistence.setMissionCompletedAt(project.id, completedAt);
        set({ missionCompletedAt: completedAt });
      },

      recordMissionComplete(id) {
        const { completedMissions } = get();
        const next = withCompleted(completedMissions, id);
        if (next === completedMissions) return false;
        persistence.setCompletedMissions([...next]);
        set({ completedMissions: next });
        return true;
      },

      setDiagnoseEnabled(enabled) {
        const { project, missionId, diagnosis } = get();
        if (!project || missionId === null || diagnosis.enabled === enabled) return;
        const next = { ...diagnosis, enabled };
        persistence.setDiagnosis(project.id, next);
        set({ diagnosis: next });
      },

      guessLayer(key, kind) {
        const { project, missionId, diagnosis } = get();
        if (!project || missionId === null) return;
        const next = applyGuess(diagnosis, key, kind);
        if (next === diagnosis) return;
        persistence.setDiagnosis(project.id, next);
        set({ diagnosis: next });
      },

      showAudit() {
        const { project, missionId, diagnosis } = get();
        if (!project || missionId === null || diagnosis.auditShown) return;
        const next = { ...diagnosis, auditShown: true };
        persistence.setDiagnosis(project.id, next);
        set({ diagnosis: next });
      },

      recordBestScore() {
        const { missionId, diagnosis, hintsShown, bestScores } = get();
        if (missionId === null || !diagnosis.enabled) return;
        const next = withBestScore(bestScores, missionId, scoreOf(diagnosis, hintsShown));
        if (next === bestScores) return;
        persistence.setBestScores(next);
        set({ bestScores: next });
      },

      async openProject(id) {
        try {
          const project = await persistence.loadProject(id);
          if (project) open(project);
          else showToast('error', 'That project no longer exists.');
        } catch (error) {
          showToast('error', errorText(error));
        }
      },

      async deleteProject(id) {
        try {
          await persistence.deleteProject(id);
          if (get().project?.id === id) {
            persistence.setLastProjectId(null);
            set({
              project: null,
              history: EMPTY_HISTORY,
              selection: null,
              trace: null,
              activeEnvironmentId: null,
              missionId: null,
              hintsShown: 0,
              missionCollapsed: false,
              incidentStartedAt: null,
              missionCompletedAt: null,
              diagnosis: initialDiagnosis(false),
              journal: [],
              missionStart: null,
            });
          }
        } catch (error) {
          showToast('error', errorText(error));
        }
      },

      listProjects: () => persistence.listProjects(),

      async importProject(text) {
        let json: unknown;
        try {
          json = JSON.parse(text);
        } catch {
          showToast('error', 'Import failed: the file is not valid JSON.');
          return;
        }
        const parsed = parseProject(json);
        if (!parsed.ok) {
          showToast('error', `Import failed: ${parsed.error}`);
          return;
        }
        try {
          // A fresh id keeps an import from silently overwriting a stored project.
          const clash = await persistence.hasProject(parsed.project.id);
          open(clash ? { ...parsed.project, id: random.id() } : parsed.project);
          showToast('info', `Imported ${parsed.project.name}.`);
        } catch (error) {
          showToast('error', errorText(error));
        }
      },

      renameProject(name) {
        const trimmed = name.trim();
        if (trimmed === '') return;
        commit('Rename project', (draft) => {
          draft.name = trimmed;
        });
      },

      showToast,
      dismissToast() {
        clearTimeout(toastTimer);
        set({ toast: null });
      },
    };
  });
}

export function startAutosave(
  store: LabStore,
  persistence: Persistence,
  delayMs = 500,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: LabProject | null = null;

  const flush = (): void => {
    clearTimeout(timer);
    if (!pending) return;
    const project = pending;
    pending = null;
    persistence.saveProject(project).catch((error: unknown) => {
      store.getState().showToast('error', `Could not save: ${errorText(error)}`);
    });
  };

  const unsubscribe = store.subscribe((state, prev) => {
    if (state.project === prev.project) return;
    if (!state.project) {
      clearTimeout(timer);
      pending = null;
      return;
    }
    pending = state.project;
    clearTimeout(timer);
    timer = setTimeout(flush, delayMs);
  });

  return () => {
    unsubscribe();
    flush();
  };
}
