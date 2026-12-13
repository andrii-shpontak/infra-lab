import type { Mission } from '../../engine/missions/types';
import { incidentMission } from '../incidents/incident';
import { formatIncidentCode, parseIncidentMissionId } from '../incidents/code';
import { MISSIONS } from './index';

const incidents = new Map<string, Mission | null>();

/** Looks in `MISSIONS`, then generates an incident for `incident:` ids; cached so React sees one object per id. */
export function findMission(id: string | null): Mission | null {
  if (id === null) return null;
  const fixed = MISSIONS.find((mission) => mission.id === id);
  if (fixed !== undefined) return fixed;
  const code = parseIncidentMissionId(id);
  if (code === null) return null;
  const cached = incidents.get(id);
  if (cached !== undefined) return cached;
  const mission = incidentMission(formatIncidentCode(code));
  incidents.set(id, mission);
  return mission;
}
