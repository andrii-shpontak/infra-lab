import { describe, expect, it } from 'vitest';
import {
  MAX_FRAME_MS,
  MAX_RPS,
  rpsFromSlider,
  shouldNotify,
  simMsForFrame,
  sliderFromRps,
  SLIDER_STEPS,
} from './runner';

describe('simMsForFrame', () => {
  it('scales the real time by the speed', () => {
    expect(simMsForFrame(16, 1)).toBe(16);
    expect(simMsForFrame(100, 5)).toBe(500);
    expect(simMsForFrame(100, 20)).toBe(2000);
  });

  it('caps a long frame and ignores a negative one', () => {
    expect(simMsForFrame(10_000, 1)).toBe(MAX_FRAME_MS);
    expect(simMsForFrame(10_000, 20)).toBe(MAX_FRAME_MS * 20);
    expect(simMsForFrame(-5, 5)).toBe(0);
  });
});

describe('rps slider', () => {
  it('maps the ends of the slider to the rps limits', () => {
    expect(rpsFromSlider(0)).toBe(1);
    expect(rpsFromSlider(SLIDER_STEPS)).toBe(MAX_RPS);
  });

  it('clamps positions outside the slider', () => {
    expect(rpsFromSlider(-50)).toBe(1);
    expect(rpsFromSlider(SLIDER_STEPS * 2)).toBe(MAX_RPS);
  });

  it('round-trips within one slider step', () => {
    for (const rps of [1, 20, 150, 1000, 5000]) {
      const back = rpsFromSlider(sliderFromRps(rps));
      expect(Math.abs(back - rps) / rps).toBeLessThan(0.01);
    }
  });

  it('gives small values room', () => {
    expect(sliderFromRps(150)).toBeGreaterThan(SLIDER_STEPS / 2);
  });
});

describe('shouldNotify', () => {
  const base = {
    samples: 3,
    events: 1,
    notifiedSamples: 3,
    notifiedEvents: 1,
    now: 1000,
    lastAt: 0,
  };

  it('stays quiet when nothing was added', () => {
    expect(shouldNotify(base)).toBe(false);
  });

  it('fires for a new sample or a new event after the gap', () => {
    expect(shouldNotify({ ...base, samples: 4 })).toBe(true);
    expect(shouldNotify({ ...base, events: 2 })).toBe(true);
  });

  it('waits out the throttle gap', () => {
    expect(shouldNotify({ ...base, samples: 4, now: 1050, lastAt: 1000 })).toBe(false);
    expect(shouldNotify({ ...base, samples: 4, now: 1100, lastAt: 1000 })).toBe(true);
  });
});
