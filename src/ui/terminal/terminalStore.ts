import { create } from 'zustand';
import type { TerminalResult } from '../../engine';

export interface TerminalEntry {
  id: number;
  prompt: string;
  command: string;
  result: TerminalResult;
}

interface TerminalState {
  /** Screens and histories are per project and per place (laptop or server), so each keeps its own scrollback. */
  screens: Record<string, TerminalEntry[]>;
  histories: Record<string, string[]>;
  nextId: number;
  /** `laptop` or `host:<id>`; the project id is added where a screen is looked up. */
  place: string;
  setPlace(place: string): void;
  run(key: string, prompt: string, command: string, result: TerminalResult): void;
}

const MAX_ENTRIES = 200;

export const useTerminal = create<TerminalState>((set) => ({
  screens: {},
  histories: {},
  nextId: 1,
  place: 'laptop',
  setPlace(place) {
    set({ place });
  },
  run(key, prompt, command, result) {
    set((state) => {
      const history = state.histories[key] ?? [];
      const nextHistory =
        command.trim() === '' || history.at(-1) === command ? history : [...history, command];
      if (result.clear) {
        return {
          screens: { ...state.screens, [key]: [] },
          histories: { ...state.histories, [key]: nextHistory },
        };
      }
      const entry: TerminalEntry = { id: state.nextId, prompt, command, result };
      return {
        nextId: state.nextId + 1,
        screens: {
          ...state.screens,
          [key]: [...(state.screens[key] ?? []), entry].slice(-MAX_ENTRIES),
        },
        histories: { ...state.histories, [key]: nextHistory },
      };
    });
  },
}));
