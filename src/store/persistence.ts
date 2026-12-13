import { openDB, type DBSchema } from 'idb';
import { parseProject, type InfraGraph, type LabProject } from '../engine';
import { MAX_JOURNAL, type JournalEntry, type JournalKind } from '../engine/missions/debrief';
import type { View } from './labStore';
import { isMobileViewport } from '../ui/useIsMobile';
import { parseBestScores, parseDiagnosis, type DiagnosisState } from '../ui/missions/diagnosis';

export interface ProjectSummary {
  id: string;
  name: string;
  updatedAt: string;
}

export type BottomPanelTab =
  'audit' | 'trace' | 'reachability' | 'simulate' | 'terminal' | 'changes' | 'cost';

export interface BottomPanelState {
  open: boolean;
  tab: BottomPanelTab;
}

export const DEFAULT_LAPTOP_IP = '192.0.2.10';

export interface Persistence {
  listProjects(): Promise<ProjectSummary[]>;
  hasProject(id: string): Promise<boolean>;
  /** Resolves to `null` when the id is unknown; rejects when the stored data fails validation. */
  loadProject(id: string): Promise<LabProject | null>;
  saveProject(project: LabProject): Promise<void>;
  deleteProject(id: string): Promise<void>;
  getLastProjectId(): string | null;
  setLastProjectId(id: string | null): void;
  getView(): View;
  setView(view: View): void;
  getBottomPanel(): BottomPanelState;
  setBottomPanel(state: BottomPanelState): void;
  getAuditDisabled(): string[];
  setAuditDisabled(ids: string[]): void;
  getLaptopIp(): string;
  setLaptopIp(ip: string): void;
  getEnvironmentId(projectId: string): string | null;
  setEnvironmentId(projectId: string, environmentId: string): void;
  getMissionId(projectId: string): string | null;
  setMissionId(projectId: string, missionId: string): void;
  getCompletedMissions(): string[];
  setCompletedMissions(ids: string[]): void;
  getMissionHints(projectId: string): number;
  setMissionHints(projectId: string, shown: number): void;
  getMissionCollapsed(projectId: string): boolean;
  setMissionCollapsed(projectId: string, collapsed: boolean): void;
  /** Epoch milliseconds; `null` for a project that is not an incident. */
  getIncidentStarted(projectId: string): number | null;
  setIncidentStarted(projectId: string, at: number): void;
  /** Epoch milliseconds; `null` until the mission was first completed. */
  getMissionCompletedAt(projectId: string): number | null;
  setMissionCompletedAt(projectId: string, at: number): void;
  getDiagnosis(projectId: string, defaultEnabled: boolean): DiagnosisState;
  setDiagnosis(projectId: string, state: DiagnosisState): void;
  getBestScores(): Record<string, number>;
  setBestScores(scores: Record<string, number>): void;
  getJournal(projectId: string): readonly JournalEntry[];
  setJournal(projectId: string, journal: readonly JournalEntry[]): void;
  getMissionStart(projectId: string): MissionStart | null;
  setMissionStart(projectId: string, start: MissionStart): void;
  pruneMissionRecords(projectIds: readonly string[]): void;
}

/** The mission as it was built, for the debrief; `null` when it began before this was recorded. */
export interface MissionStart {
  /** Epoch milliseconds. */
  at: number;
  graph: InfraGraph;
}

interface InfraLabDb extends DBSchema {
  projects: { key: string; value: unknown };
}

const LAST_PROJECT_KEY = 'infra-lab:last-project';
const VIEW_KEY = 'infra-lab:view';
const BOTTOM_PANEL_KEY = 'infra-lab:bottom-panel';
const AUDIT_DISABLED_KEY = 'infra-lab:audit-disabled';
const LAPTOP_IP_KEY = 'infra-lab:laptop-ip';
const environmentKey = (projectId: string): string => `infra-lab:environment:${projectId}`;
const missionKey = (projectId: string): string => `infra-lab:mission:${projectId}`;
const MISSIONS_COMPLETED_KEY = 'infra-lab:missions-completed';
const missionHintsKey = (projectId: string): string => `infra-lab:mission-hints:${projectId}`;
const missionCollapsedKey = (projectId: string): string =>
  `infra-lab:mission-collapsed:${projectId}`;

const incidentStartedKey = (projectId: string): string => `infra-lab:incident-started:${projectId}`;
const missionCompletedKey = (projectId: string): string =>
  `infra-lab:mission-completed:${projectId}`;

const diagnosisKey = (projectId: string): string => `infra-lab:diagnosis:${projectId}`;
const JOURNAL_PREFIX = 'infra-lab:mission-journal:';
const MISSION_START_PREFIX = 'infra-lab:mission-start:';
const journalKey = (projectId: string): string => `${JOURNAL_PREFIX}${projectId}`;
const missionStartKey = (projectId: string): string => `${MISSION_START_PREFIX}${projectId}`;
const BEST_SCORES_KEY = 'infra-lab:best-scores';

function readTime(key: string): number | null {
  const stored = Number(localStorage.getItem(key));
  return Number.isFinite(stored) && stored > 0 ? stored : null;
}

/** Debrief data is the only thing a full storage may cost; it must never break the app. */
function writeBestEffort(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    return;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? null : (JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

const JOURNAL_KINDS: readonly JournalKind[] = ['command', 'trace', 'hint', 'goal', 'simulation'];

function parseJournal(stored: unknown): JournalEntry[] {
  if (!Array.isArray(stored)) return [];
  const entries: JournalEntry[] = [];
  const items: unknown[] = stored;
  for (const item of items) {
    if (
      !isRecord(item) ||
      typeof item.at !== 'number' ||
      typeof item.text !== 'string' ||
      typeof item.ok !== 'boolean'
    ) {
      continue;
    }
    const kind = JOURNAL_KINDS.find((candidate) => candidate === item.kind);
    if (kind === undefined) continue;
    entries.push(
      typeof item.firstLine === 'string'
        ? { at: item.at, kind, text: item.text, ok: item.ok, firstLine: item.firstLine }
        : { at: item.at, kind, text: item.text, ok: item.ok },
    );
  }
  return entries.slice(-MAX_JOURNAL);
}

const dbPromise = () =>
  openDB<InfraLabDb>('infra-lab', 1, {
    upgrade(db) {
      db.createObjectStore('projects', { keyPath: 'id' });
    },
  });

export const browserPersistence: Persistence = {
  async listProjects() {
    const db = await dbPromise();
    const summaries: ProjectSummary[] = [];
    for (const raw of await db.getAll('projects')) {
      const parsed = parseProject(raw);
      if (parsed.ok) {
        const { id, name, updatedAt } = parsed.project;
        summaries.push({ id, name, updatedAt });
      }
    }
    return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },
  async hasProject(id) {
    const db = await dbPromise();
    return (await db.getKey('projects', id)) !== undefined;
  },
  async loadProject(id) {
    const db = await dbPromise();
    const raw = await db.get('projects', id);
    if (raw === undefined) return null;
    const parsed = parseProject(raw);
    if (!parsed.ok) throw new Error(`Stored project is invalid: ${parsed.error}`);
    return parsed.project;
  },
  async saveProject(project) {
    const db = await dbPromise();
    await db.put('projects', project);
  },
  async deleteProject(id) {
    const db = await dbPromise();
    await db.delete('projects', id);
    localStorage.removeItem(journalKey(id));
    localStorage.removeItem(missionStartKey(id));
  },
  getLastProjectId: () => localStorage.getItem(LAST_PROJECT_KEY),
  setLastProjectId(id) {
    if (id === null) localStorage.removeItem(LAST_PROJECT_KEY);
    else localStorage.setItem(LAST_PROJECT_KEY, id);
  },
  getView() {
    const stored = localStorage.getItem(VIEW_KEY);
    return stored === 'topology' || stored === 'config' ? stored : 'services';
  },
  setView: (view) => {
    localStorage.setItem(VIEW_KEY, view);
  },
  getBottomPanel() {
    const stored = readJson(BOTTOM_PANEL_KEY);
    const tab =
      isRecord(stored) &&
      (stored.tab === 'trace' ||
        stored.tab === 'reachability' ||
        stored.tab === 'simulate' ||
        stored.tab === 'terminal' ||
        stored.tab === 'changes' ||
        stored.tab === 'cost')
        ? stored.tab
        : 'audit';
    // A full-screen panel at load would hide the canvas the user came back to.
    return { open: isRecord(stored) && stored.open === true && !isMobileViewport(), tab };
  },
  setBottomPanel(state) {
    localStorage.setItem(BOTTOM_PANEL_KEY, JSON.stringify(state));
  },
  getAuditDisabled() {
    const stored = readJson(AUDIT_DISABLED_KEY);
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : [];
  },
  setAuditDisabled(ids) {
    localStorage.setItem(AUDIT_DISABLED_KEY, JSON.stringify(ids));
  },
  getLaptopIp: () => localStorage.getItem(LAPTOP_IP_KEY) ?? DEFAULT_LAPTOP_IP,
  setLaptopIp(ip) {
    localStorage.setItem(LAPTOP_IP_KEY, ip);
  },
  getEnvironmentId: (projectId) => localStorage.getItem(environmentKey(projectId)),
  setEnvironmentId(projectId, environmentId) {
    localStorage.setItem(environmentKey(projectId), environmentId);
  },
  getMissionId: (projectId) => localStorage.getItem(missionKey(projectId)),
  setMissionId(projectId, missionId) {
    localStorage.setItem(missionKey(projectId), missionId);
  },
  getCompletedMissions() {
    const stored = readJson(MISSIONS_COMPLETED_KEY);
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : [];
  },
  setCompletedMissions(ids) {
    localStorage.setItem(MISSIONS_COMPLETED_KEY, JSON.stringify(ids));
  },
  getMissionHints(projectId) {
    const stored = Number(localStorage.getItem(missionHintsKey(projectId)));
    return Number.isInteger(stored) && stored > 0 ? stored : 0;
  },
  setMissionHints(projectId, shown) {
    localStorage.setItem(missionHintsKey(projectId), String(shown));
  },
  getMissionCollapsed: (projectId) => localStorage.getItem(missionCollapsedKey(projectId)) === '1',
  setMissionCollapsed(projectId, collapsed) {
    localStorage.setItem(missionCollapsedKey(projectId), collapsed ? '1' : '0');
  },
  getIncidentStarted: (projectId) => readTime(incidentStartedKey(projectId)),
  setIncidentStarted(projectId, at) {
    localStorage.setItem(incidentStartedKey(projectId), String(at));
  },
  getMissionCompletedAt: (projectId) => readTime(missionCompletedKey(projectId)),
  setMissionCompletedAt(projectId, at) {
    writeBestEffort(missionCompletedKey(projectId), String(at));
  },
  getDiagnosis: (projectId, defaultEnabled) =>
    parseDiagnosis(readJson(diagnosisKey(projectId)), defaultEnabled),
  setDiagnosis(projectId, state) {
    localStorage.setItem(diagnosisKey(projectId), JSON.stringify(state));
  },
  getBestScores: () => parseBestScores(readJson(BEST_SCORES_KEY)),
  setBestScores(scores) {
    localStorage.setItem(BEST_SCORES_KEY, JSON.stringify(scores));
  },
  getJournal: (projectId) => parseJournal(readJson(journalKey(projectId))),
  setJournal(projectId, journal) {
    writeBestEffort(journalKey(projectId), JSON.stringify(journal));
  },
  getMissionStart(projectId) {
    const stored = readJson(missionStartKey(projectId));
    if (!isRecord(stored) || typeof stored.at !== 'number') return null;
    const parsed = parseProject(stored.project);
    return parsed.ok ? { at: stored.at, graph: parsed.project.graph } : null;
  },
  setMissionStart(projectId, { at, graph }) {
    const project: LabProject = {
      schemaVersion: 7,
      id: projectId,
      name: '',
      createdAt: '',
      updatedAt: '',
      graph,
      layout: {},
    };
    writeBestEffort(missionStartKey(projectId), JSON.stringify({ at, project }));
  },
  pruneMissionRecords(projectIds) {
    const known = new Set(projectIds);
    const stale: string[] = [];
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      const prefix = [JOURNAL_PREFIX, MISSION_START_PREFIX].find((p) => key?.startsWith(p));
      if (key !== null && prefix !== undefined && !known.has(key.slice(prefix.length))) {
        stale.push(key);
      }
    }
    for (const key of stale) localStorage.removeItem(key);
  },
};
