export type IncidentLevel = 1 | 2 | 3;

export interface IncidentCode {
  seed: number;
  level: IncidentLevel;
}

const MAX_SEED = 0xffffffff;
const ID_PREFIX = 'incident:';

export const formatIncidentCode = ({ seed, level }: IncidentCode): string =>
  `${seed.toString(36)}-${String(level)}`;

/** Accepts only the canonical spelling, so one incident has exactly one code and one mission id. */
export function parseIncidentCode(text: string): IncidentCode | null {
  const match = /^([0-9a-z]{1,7})-([123])$/.exec(text.trim().toLowerCase());
  if (match === null) return null;
  const [, seedText, levelText] = match;
  if (seedText === undefined || levelText === undefined) return null;
  const seed = Number.parseInt(seedText, 36);
  if (seed > MAX_SEED) return null;
  const level = Number(levelText) as IncidentLevel;
  const code = { seed, level };
  return formatIncidentCode(code) === `${seedText}-${levelText}` ? code : null;
}

export const incidentMissionId = (code: IncidentCode): string =>
  `${ID_PREFIX}${formatIncidentCode(code)}`;

export function parseIncidentMissionId(id: string): IncidentCode | null {
  return id.startsWith(ID_PREFIX) ? parseIncidentCode(id.slice(ID_PREFIX.length)) : null;
}

const HASH_PREFIX = '#incident=';

export const isIncidentHash = (hash: string): boolean => hash.startsWith(HASH_PREFIX);

export const incidentFromHash = (hash: string): IncidentCode | null =>
  isIncidentHash(hash) ? parseIncidentCode(hash.slice(HASH_PREFIX.length)) : null;

export const incidentLink = (code: IncidentCode, page: string): string =>
  `${page}${HASH_PREFIX}${formatIncidentCode(code)}`;
