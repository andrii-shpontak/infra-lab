import { describe, expect, it } from 'vitest';
import { DWELL_MS, MOVE_MS, packetFrame, timelineLength } from './packetTimeline';

const points = [
  { x: 0, y: 0 },
  { x: 100, y: 200 },
];

describe('packetFrame', () => {
  it('pauses at the first stop, moves in a straight line, pauses and finishes', () => {
    expect(packetFrame(points, 10)).toMatchObject({ x: 0, y: 0, index: 0, moving: false });
    expect(packetFrame(points, DWELL_MS + MOVE_MS / 2)).toMatchObject({
      x: 50,
      y: 100,
      index: 0,
      moving: true,
    });
    expect(packetFrame(points, DWELL_MS + MOVE_MS + 10)).toMatchObject({
      x: 100,
      index: 1,
      moving: false,
      done: false,
    });
    expect(packetFrame(points, timelineLength(2))).toMatchObject({ x: 100, y: 200, done: true });
  });

  it('is null without stops and done at once for one stop after its pause', () => {
    expect(packetFrame([], 0)).toBeNull();
    expect(packetFrame([{ x: 1, y: 2 }], DWELL_MS)).toMatchObject({ x: 1, y: 2, done: true });
  });
});
