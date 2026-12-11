import { useStore } from 'zustand';
import { browserRandom } from './browserRandom';
import type { Environment } from '../engine';
import { resolveEnvironment } from './environment';
import { createLabStore, type LabState } from './labStore';
import { browserPersistence } from './persistence';

export const labStore = createLabStore({
  random: browserRandom,
  persistence: browserPersistence,
  now: () => new Date(),
});

export function useLab<T>(selector: (state: LabState) => T): T {
  return useStore(labStore, selector);
}

export function useActiveEnvironment(): Environment | null {
  return useLab((s) => resolveEnvironment(s.project?.graph, s.activeEnvironmentId));
}

export { browserPersistence, browserRandom };
