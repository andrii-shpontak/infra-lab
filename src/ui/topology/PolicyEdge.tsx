import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from '@xyflow/react';

/** Where along the line, from the source, the label sits: near the target, so it does not cover the cards in between. */
const LABEL_POSITION = 0.78;

export function PolicyEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style,
  label,
  markerEnd,
}: EdgeProps) {
  const [path] = getBezierPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
  });
  const x = sourceX + (targetX - sourceX) * LABEL_POSITION;
  const y = sourceY + (targetY - sourceY) * LABEL_POSITION;
  return (
    <>
      <BaseEdge id={id} path={path} style={style} markerEnd={markerEnd} />
      {typeof label === 'string' && label !== '' && (
        <EdgeLabelRenderer>
          <span
            className="nodrag nopan pointer-events-none absolute rounded-full border border-emerald-400/30 bg-[#11111a] px-1.5 py-px font-mono text-[10px] leading-tight text-emerald-200"
            style={{ transform: `translate(-50%, -50%) translate(${String(x)}px, ${String(y)}px)` }}
          >
            {label}
          </span>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
