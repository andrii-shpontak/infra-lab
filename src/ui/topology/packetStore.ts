import { create } from 'zustand';
import { useDiagnosisGate } from '../analysis';

interface PacketState {
  /** Bumped by the Replay button; the overlay restarts whenever it changes. */
  runs: number;
  replay(): void;
}

export const usePacketStore = create<PacketState>()((set) => ({
  runs: 0,
  replay: () => {
    set((s) => ({ runs: s.runs + 1 }));
  },
}));

/** The animation ends on the failing hop, so it waits until the user has found it. */
export function usePacketAllowed(): boolean {
  return !useDiagnosisGate().undiagnosed;
}
