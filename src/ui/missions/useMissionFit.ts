import { useReactFlow, type FitViewOptions } from '@xyflow/react';
import { useEffect, useRef } from 'react';
import { useLab } from '../../store';
import { useMission } from './useMission';

// React Flow's own default is 5%. Two objects with the same padding: a new identity is what triggers the refit.
const DOCKED: FitViewOptions = { padding: '5%' };
const UNDOCKED: FitViewOptions = { padding: '5%' };
const REFIT_MS = 250;

/**
 * The expanded mission panel is docked beside the canvas, so the canvas itself shrinks;
 * this refits when the panel appears, disappears, expands or collapses.
 */
export function useMissionFit(): FitViewOptions {
  const { fitView } = useReactFlow();
  const hasMission = useMission() !== null;
  const expanded = !useLab((s) => s.missionCollapsed);
  const options = hasMission && expanded ? DOCKED : UNDOCKED;
  const previous = useRef(options);

  useEffect(() => {
    if (previous.current === options) return;
    previous.current = options;
    const timer = setTimeout(() => {
      void fitView({ ...options, duration: REFIT_MS });
    }, 50);
    return () => {
      clearTimeout(timer);
    };
  }, [options, fitView]);

  return options;
}
