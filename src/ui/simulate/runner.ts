export const SPEEDS = [1, 5, 20] as const;
export type Speed = (typeof SPEEDS)[number];

export const MIN_RPS = 1;
export const MAX_RPS = 5000;
export const SLIDER_STEPS = 1000;

/** A frame after a hidden tab can be seconds long; capping it keeps one catch-up step small. */
export const MAX_FRAME_MS = 250;

/** Minimum gap between re-renders, so the canvas stays smooth while the engine runs every frame. */
export const NOTIFY_GAP_MS = 100;

export function simMsForFrame(deltaMs: number, speed: Speed): number {
  return Math.min(Math.max(deltaMs, 0), MAX_FRAME_MS) * speed;
}

/** Logarithmic, so the slider has as much room for 10-100 rps as for 1000-5000. */
export function rpsFromSlider(position: number): number {
  const fraction = Math.min(Math.max(position, 0), SLIDER_STEPS) / SLIDER_STEPS;
  const rps = Math.round(Math.exp(fraction * Math.log(MAX_RPS)));
  return Math.min(MAX_RPS, Math.max(MIN_RPS, rps));
}

export function sliderFromRps(rps: number): number {
  const clamped = Math.min(MAX_RPS, Math.max(MIN_RPS, rps));
  return Math.round((Math.log(clamped) / Math.log(MAX_RPS)) * SLIDER_STEPS);
}

export interface NotifyInput {
  samples: number;
  events: number;
  notifiedSamples: number;
  notifiedEvents: number;
  now: number;
  lastAt: number;
}

/** The charts and badges only change when a sample or event is added, so nothing else forces a render. */
export function shouldNotify(input: NotifyInput): boolean {
  const changed = input.samples !== input.notifiedSamples || input.events !== input.notifiedEvents;
  return changed && input.now - input.lastAt >= NOTIFY_GAP_MS;
}
