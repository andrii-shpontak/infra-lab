import type { NodeKind, Position } from '../engine';

const COLUMN_STEP = 340;
const ROW_STEP = 160;
const MARGIN = 120;
const COLUMN_OF: Record<NodeKind, number> = { proxy: 0, app: 1, database: 2 };

/**
 * Lays imported cards out left to right by role (proxies, apps, databases),
 * so dependency arrows mostly point right instead of hiding under cards.
 * The block starts to the right of everything already on the canvas.
 */
export function importPositions(
  existing: readonly Position[],
  kinds: readonly NodeKind[],
): Position[] {
  const left =
    existing.length === 0 ? 0 : Math.max(...existing.map((p) => p.x)) + COLUMN_STEP + MARGIN;
  const top = existing.length === 0 ? 0 : Math.min(...existing.map((p) => p.y));
  const rows = [0, 0, 0];
  return kinds.map((kind) => {
    const column = COLUMN_OF[kind];
    const row = rows[column] ?? 0;
    rows[column] = row + 1;
    return { x: left + column * COLUMN_STEP, y: top + row * ROW_STEP };
  });
}
