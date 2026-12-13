export const MOVE_MS = 450;
export const DWELL_MS = 250;

export interface Point {
  x: number;
  y: number;
}

export interface PacketFrame extends Point {
  /** Index of the stop the packet is at or heading away from. */
  index: number;
  moving: boolean;
  done: boolean;
}

export const timelineLength = (stops: number): number =>
  stops === 0 ? 0 : stops * DWELL_MS + (stops - 1) * MOVE_MS;

/** Where the packet is `elapsed` ms after the start: a pause at each stop, a straight move between them. */
export function packetFrame(points: readonly Point[], elapsed: number): PacketFrame | null {
  const first = points[0];
  if (first === undefined) return null;
  let t = elapsed;
  for (let index = 0; index < points.length; index++) {
    const from = points[index];
    if (from === undefined) break;
    if (t < DWELL_MS) return { ...from, index, moving: false, done: false };
    t -= DWELL_MS;
    const to = points[index + 1];
    if (to === undefined) break;
    if (t < MOVE_MS) {
      const k = t / MOVE_MS;
      return {
        x: from.x + (to.x - from.x) * k,
        y: from.y + (to.y - from.y) * k,
        index,
        moving: true,
        done: false,
      };
    }
    t -= MOVE_MS;
  }
  const last = points[points.length - 1] ?? first;
  return { ...last, index: points.length - 1, moving: false, done: true };
}
