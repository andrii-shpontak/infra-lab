import { formatIncidentCode, type IncidentLevel } from '../../content/incidents/code';

/** A fresh code; the seed comes from the browser's CSPRNG so two people rarely meet the same incident. */
export function randomIncidentCode(level: IncidentLevel): string {
  const [seed] = crypto.getRandomValues(new Uint32Array(1));
  return formatIncidentCode({ seed: seed ?? 0, level });
}

/** `4m 12s`, `1h 03m`; whole seconds, never negative. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${String(hours)}h ${String(minutes).padStart(2, '0')}m`;
  if (minutes > 0) return `${String(minutes)}m ${String(seconds).padStart(2, '0')}s`;
  return `${String(seconds)}s`;
}
