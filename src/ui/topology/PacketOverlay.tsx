import { ViewportPortal, useReactFlow, useViewport } from '@xyflow/react';
import { useEffect, useState } from 'react';
import type { TraceResult } from '../../engine';
import { useTraceResult } from '../analysis';
import { HOP_LAYERS } from '../bottom/hopLayers';
import { STATUS_COLOR, packetSteps, type PacketStep } from '../tracePath';
import { packetFrame, timelineLength, type PacketFrame, type Point } from './packetTimeline';
import { usePacketAllowed, usePacketStore } from './packetStore';

const MAX_SYMPTOM = 60;
const MAX_CHIP_SCALE = 2.5;
/** Lets a changed graph finish its layout, so the packet aims at where the cards end up. */
const START_DELAY_MS = 350;

interface Run {
  result: TraceResult;
  steps: PacketStep[];
  points: Point[];
  frame: PacketFrame;
}

const reducedMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function firstLine(text: string): string {
  const line = text.split('\n')[0] ?? '';
  return line.length > MAX_SYMPTOM ? `${line.slice(0, MAX_SYMPTOM - 1)}…` : line;
}

// Above selected cards, which React Flow lifts to z-index 1000.
export function PacketOverlay() {
  const result = useTraceResult();
  const runs = usePacketStore((s) => s.runs);
  const allowed = usePacketAllowed();
  const { getInternalNode } = useReactFlow();
  const { zoom } = useViewport();
  const [run, setRun] = useState<Run | null>(null);

  useEffect(() => {
    if (!allowed || !result || result.outcome.kind === 'invalid') return;
    let frameId = 0;
    const timer = setTimeout(() => {
      const steps: PacketStep[] = [];
      const points: Point[] = [];
      for (const step of packetSteps(result, true)) {
        const node = getInternalNode(step.key);
        if (!node) continue;
        const { x, y } = node.internals.positionAbsolute;
        points.push({
          x: x + (node.measured.width ?? 0) / 2,
          y: y + (node.measured.height ?? 0) / 2,
        });
        steps.push(step);
      }
      const show = (elapsed: number): PacketFrame | null => {
        const frame = packetFrame(points, elapsed);
        if (frame) setRun({ result, steps, points, frame });
        return frame;
      };
      if (reducedMotion()) {
        show(timelineLength(points.length));
        return;
      }
      const started = performance.now();
      const tick = (now: number): void => {
        if (!show(now - started)?.done) frameId = requestAnimationFrame(tick);
      };
      frameId = requestAnimationFrame(tick);
    }, START_DELAY_MS);
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frameId);
    };
  }, [result, runs, allowed, getInternalNode]);

  if (!allowed || !run || run.result !== result) return null;
  const { steps, frame } = run;
  const step = steps[frame.index];
  if (!step) return null;
  const color = STATUS_COLOR[step.status];
  const scale = Math.min(MAX_CHIP_SCALE, 1 / zoom);
  const { outcome } = run.result;
  const finale = frame.done ? outcome : null;

  return (
    <ViewportPortal>
      <div
        className="pointer-events-none absolute left-0 top-0 z-[2000]"
        style={{ transform: `translate(${String(frame.x)}px, ${String(frame.y)}px)` }}
      >
        <div style={{ transform: `scale(${String(scale)})`, transformOrigin: '0 0' }}>
          {finale?.kind === 'blocked' ? (
            <span
              className="packet-burst absolute left-0 top-0 size-9 rounded-full border-2"
              style={{ borderColor: STATUS_COLOR.fail, background: `${STATUS_COLOR.fail}55` }}
            />
          ) : finale?.kind === 'reached' ? (
            <span
              className="absolute left-0 top-0 size-9 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px]"
              style={{ borderColor: STATUS_COLOR.pass }}
            />
          ) : (
            <span
              className="absolute left-0 top-0 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white"
              style={{ background: color, boxShadow: `0 0 12px 3px ${color}` }}
            />
          )}
          <div className="absolute left-5 top-3 flex w-max max-w-72 flex-col gap-1 text-[11px]">
            {finale ? (
              finale.kind === 'reached' ? (
                <Tag color={STATUS_COLOR.pass}>Reached</Tag>
              ) : finale.kind === 'blocked' ? (
                <Tag color={STATUS_COLOR.fail}>{firstLine(finale.symptom)}</Tag>
              ) : null
            ) : (
              <div className="flex flex-wrap gap-1">
                {step.layers.map((layer) => (
                  <Tag key={layer} color={color}>
                    {HOP_LAYERS[layer].label}
                  </Tag>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </ViewportPortal>
  );
}

function Tag({ color, children }: { color: string; children: string }) {
  return (
    <span
      className="rounded border bg-[#11111a]/95 px-1.5 py-0.5 font-mono"
      style={{ borderColor: color, color }}
    >
      {children}
    </span>
  );
}
