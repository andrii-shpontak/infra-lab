import { openDB, type DBSchema } from 'idb';
import { parseProject, type LabProject } from '../engine';
import type { View } from './labStore';

export interface ProjectSummary {
  id: string;
  name: string;
  updatedAt: string;
}

export type BottomPanelTab = 'audit' | 'trace' | 'reachability' | 'simulate' | 'terminal';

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
        stored.tab === 'terminal')
        ? stored.tab
        : 'audit';
    return { open: isRecord(stored) && stored.open === true, tab };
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
};
