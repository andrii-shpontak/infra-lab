import type { LabProject } from '../engine';
import { initialDiagnosis, type DiagnosisState } from '../ui/missions/diagnosis';
import type { View } from './labStore';
import type { JournalEntry } from '../engine/missions/debrief';
import type { BottomPanelState, MissionStart, Persistence } from './persistence';

export function fakePersistence(): Persistence {
  const saved = new Map<string, LabProject>();
  let last: string | null = null;
  let view: View = 'services';
  let bottomPanel: BottomPanelState = { open: false, tab: 'audit' };
  let auditDisabled: string[] = [];
  let laptopIp = '192.0.2.10';
  const environments = new Map<string, string>();
  const missions = new Map<string, string>();
  const hints = new Map<string, number>();
  const collapsed = new Map<string, boolean>();
  const incidentStarted = new Map<string, number>();
  const missionCompleted = new Map<string, number>();
  const diagnoses = new Map<string, DiagnosisState>();
  const journals = new Map<string, readonly JournalEntry[]>();
  const starts = new Map<string, MissionStart>();
  let bestScores: Record<string, number> = {};
  let completed: string[] = [];
  return {
    listProjects: () =>
      Promise.resolve(
        [...saved.values()].map(({ id, name, updatedAt }) => ({ id, name, updatedAt })),
      ),
    hasProject: (id) => Promise.resolve(saved.has(id)),
    loadProject: (id) => Promise.resolve(saved.get(id) ?? null),
    saveProject(project) {
      saved.set(project.id, project);
      return Promise.resolve();
    },
    deleteProject(id) {
      saved.delete(id);
      journals.delete(id);
      starts.delete(id);
      return Promise.resolve();
    },
    getLastProjectId: () => last,
    setLastProjectId(id) {
      last = id;
    },
    getView: () => view,
    setView(next) {
      view = next;
    },
    getBottomPanel: () => bottomPanel,
    setBottomPanel(next) {
      bottomPanel = next;
    },
    getAuditDisabled: () => auditDisabled,
    setAuditDisabled(next) {
      auditDisabled = next;
    },
    getLaptopIp: () => laptopIp,
    setLaptopIp(next) {
      laptopIp = next;
    },
    getEnvironmentId: (projectId) => environments.get(projectId) ?? null,
    setEnvironmentId(projectId, environmentId) {
      environments.set(projectId, environmentId);
    },
    getMissionId: (projectId) => missions.get(projectId) ?? null,
    setMissionId(projectId, missionId) {
      missions.set(projectId, missionId);
    },
    getCompletedMissions: () => completed,
    setCompletedMissions(ids) {
      completed = ids;
    },
    getMissionHints: (projectId) => hints.get(projectId) ?? 0,
    setMissionHints(projectId, shown) {
      hints.set(projectId, shown);
    },
    getMissionCollapsed: (projectId) => collapsed.get(projectId) ?? false,
    setMissionCollapsed(projectId, value) {
      collapsed.set(projectId, value);
    },
    getIncidentStarted: (projectId) => incidentStarted.get(projectId) ?? null,
    setIncidentStarted(projectId, at) {
      incidentStarted.set(projectId, at);
    },
    getMissionCompletedAt: (projectId) => missionCompleted.get(projectId) ?? null,
    setMissionCompletedAt(projectId, at) {
      missionCompleted.set(projectId, at);
    },
    getDiagnosis: (projectId, defaultEnabled) =>
      diagnoses.get(projectId) ?? initialDiagnosis(defaultEnabled),
    setDiagnosis(projectId, state) {
      diagnoses.set(projectId, state);
    },
    getBestScores: () => bestScores,
    setBestScores(scores) {
      bestScores = scores;
    },
    getJournal: (projectId) => journals.get(projectId) ?? [],
    setJournal(projectId, journal) {
      journals.set(projectId, journal);
    },
    getMissionStart: (projectId) => starts.get(projectId) ?? null,
    setMissionStart(projectId, start) {
      starts.set(projectId, start);
    },
    pruneMissionRecords(projectIds) {
      for (const records of [journals, starts]) {
        for (const id of [...records.keys()]) {
          if (!projectIds.includes(id)) records.delete(id);
        }
      }
    },
  };
}
