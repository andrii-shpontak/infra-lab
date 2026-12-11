import { useEffect } from 'react';
import { useLab } from '../../store';
import { simStore, useSim } from './simStore';

/** Mounted once at the app root, so the simulation keeps running while the Simulate tab is closed. */
export function useSimulationLoop(): void {
  const running = useSim((s) => s.running);
  const projectId = useLab((s) => s.project?.id);

  useEffect(() => {
    if (!running) return;
    let last = performance.now();
    let frame = requestAnimationFrame(function loop(now) {
      simStore.getState().frame(now - last, now);
      last = now;
      frame = requestAnimationFrame(loop);
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [running]);

  // A simulation describes one project; opening another starts clean.
  useEffect(() => {
    simStore.getState().reset();
  }, [projectId]);
}
