import { useEffect, useRef, useState } from 'react';
import { MISSIONS } from '../../content/missions';
import { labStore } from '../../store';
import { buttonClass, primaryClass } from '../dialogs';
import { randomIncidentCode } from '../missions/incidentStart';
import { useIsMobile } from '../useIsMobile';
import { useDemo } from './demoStore';
import { DEMO_STEPS } from './script';

export default function DemoPlayer() {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const applied = useRef(-1);
  const mobile = useIsMobile();
  const finished = index >= DEMO_STEPS.length;
  const step = DEMO_STEPS[index];

  useEffect(() => {
    if (index >= DEMO_STEPS.length || applied.current === index) return;
    applied.current = index;
    DEMO_STEPS[index]?.apply(labStore, mobile);
  }, [index, mobile]);

  useEffect(() => {
    if (paused || !step) return;
    const timer = setTimeout(() => {
      setIndex((current) => current + 1);
    }, step.durationMs);
    return () => {
      clearTimeout(timer);
    };
  }, [index, paused, step]);

  useEffect(() => {
    const pause = (event: PointerEvent): void => {
      if (event.target instanceof Element && event.target.closest('main') !== null) {
        setPaused(true);
      }
    };
    document.addEventListener('pointerdown', pause, true);
    return () => {
      document.removeEventListener('pointerdown', pause, true);
    };
  }, []);

  const firstMission = MISSIONS[0];

  return (
    <div
      role="region"
      aria-label="Demo"
      className="fixed top-16 left-1/2 z-[60] w-[min(92vw,40rem)] -translate-x-1/2 space-y-3 rounded-xl border border-violet-400/40 bg-[#11111a]/95 p-4 shadow-2xl max-md:bg-[#11111a]"
    >
      {finished || !step ? (
        <>
          <div className="space-y-1">
            <p className="text-sm font-semibold text-white">That was the whole loop</p>
            <p className="text-xs text-white/60">
              Design, trace, break, fix, check the files, debug in a shell. Now try it yourself.
            </p>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            {firstMission && (
              <button
                type="button"
                className={primaryClass}
                onClick={() => {
                  labStore.getState().startMission(firstMission.id);
                  void useDemo.getState().leave();
                }}
              >
                Start Mission {firstMission.number}
              </button>
            )}
            <button
              type="button"
              className={buttonClass}
              onClick={() => {
                labStore.getState().startMission(`incident:${randomIncidentCode(1)}`);
                void useDemo.getState().leave();
              }}
            >
              Try an incident
            </button>
            <button
              type="button"
              className={buttonClass}
              onClick={() => {
                useDemo.getState().keep();
              }}
            >
              Keep this project
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-sm font-medium text-white">{step.caption}</p>
            <span className="shrink-0 text-xs text-white/45">
              {index + 1} / {DEMO_STEPS.length}
              {paused && ' · paused'}
            </span>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className={buttonClass}
              onClick={() => {
                setPaused((value) => !value);
              }}
            >
              {paused ? 'Resume' : 'Pause'}
            </button>
            <button
              type="button"
              className={buttonClass}
              onClick={() => {
                setIndex((current) => current + 1);
              }}
            >
              Skip
            </button>
            <button
              type="button"
              className={buttonClass}
              onClick={() => {
                void useDemo.getState().exit();
              }}
            >
              Exit
            </button>
          </div>
        </>
      )}
    </div>
  );
}
