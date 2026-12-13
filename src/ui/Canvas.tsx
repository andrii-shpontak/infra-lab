import {
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  type Edge,
  type OnNodesChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useMemo, useState } from 'react';
import { deriveEdges, type Position } from '../engine';
import { labStore, useActiveEnvironment, useLab } from '../store';
import { usePathHighlight } from './analysis';
import { startDemo } from './demo/demoStore';
import { useMissionFit } from './missions/useMissionFit';
import { edgeRps, edgeWidth } from './simulate/liveStats';
import { useSim } from './simulate/simStore';
import { ServiceNode, type ServiceFlowNode } from './ServiceNode';
import { PATH_COLOR, linkKey } from './tracePath';

const NODE_TYPES = { service: ServiceNode };
type Size = { width: number; height: number };

export function Canvas({ onOpenTemplates }: { onOpenTemplates: () => void }) {
  const project = useLab((s) => s.project);
  const environment = useActiveEnvironment();
  const selection = useLab((s) => s.selection);
  const highlight = usePathHighlight(false);
  const stats = useSim((s) => s.stats);
  const fitOptions = useMissionFit();
  const selectedNodeId = selection?.type === 'service' ? selection.id : null;
  const selectedEdgeId = selection?.type === 'edge' ? selection.id : null;
  // While a card is dragged its position lives here, so the move is committed once on drop.
  const [dragging, setDragging] = useState<Record<string, Position>>({});
  // React Flow reports measured sizes through change events and hides cards until it gets them back.
  const [measured, setMeasured] = useState<Record<string, Size>>({});

  const environmentId = environment?.id;
  const visible = useMemo(
    () => (project?.graph.nodes ?? []).filter((n) => n.environmentId === environmentId),
    [project, environmentId],
  );

  const nodes = useMemo<ServiceFlowNode[]>(
    () =>
      visible.map((node) => ({
        id: node.id,
        type: 'service',
        position: dragging[node.id] ?? project?.layout[node.id] ?? { x: 0, y: 0 },
        measured: measured[node.id],
        selected: node.id === selectedNodeId,
        data: { nodeId: node.id },
      })),
    [project, visible, dragging, measured, selectedNodeId],
  );

  const edges = useMemo<Edge[]>(() => {
    if (!project) return [];
    const ids = new Set(visible.map((n) => n.id));
    const inEnvironment = deriveEdges(project.graph).filter(
      (edge) => ids.has(edge.sourceId) && ids.has(edge.targetId),
    );
    return inEnvironment.map((edge) => {
      const onPath = highlight?.links.get(
        linkKey(`service:${edge.sourceId}`, `service:${edge.targetId}`),
      );
      const color = onPath ? PATH_COLOR[onPath] : '#7c6bd6';
      const rps = stats ? edgeRps(stats, edge.sourceId, edge.targetId) : null;
      return {
        id: edge.id,
        animated: onPath !== undefined,
        source: edge.sourceId,
        target: edge.targetId,
        label: edge.labels.join(', '),
        selected: edge.id === selectedEdgeId,
        style: {
          stroke: onPath ? color : edge.id === selectedEdgeId ? '#a78bfa' : color,
          strokeWidth: onPath ? 3 : rps === null ? 1.75 : edgeWidth(rps),
          strokeDasharray: edge.kind === 'reference' ? '6 4' : undefined,
        },
        markerEnd: { type: MarkerType.ArrowClosed, color },
        labelStyle: { fill: '#c9c9d6', fontSize: 11 },
        labelBgStyle: { fill: '#11111a' },
        labelBgPadding: [6, 3],
        labelBgBorderRadius: 4,
      };
    });
  }, [project, visible, selectedEdgeId, highlight, stats]);

  const onNodesChange: OnNodesChange<ServiceFlowNode> = (changes) => {
    for (const change of changes.toArray()) {
      if (change.type === 'position' && change.position) {
        const { id, position } = change;
        setDragging((prev) => ({ ...prev, [id]: position }));
      } else if (change.type === 'dimensions' && change.dimensions) {
        const { id, dimensions } = change;
        setMeasured((prev) => {
          const old = prev[id];
          return old?.width === dimensions.width && old.height === dimensions.height
            ? prev
            : { ...prev, [id]: dimensions };
        });
      }
    }
  };

  const isEmpty = !project || visible.length === 0;

  return (
    <div className="relative h-full w-full">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        onNodesChange={onNodesChange}
        onNodeClick={(_, node) => {
          labStore.getState().select({ type: 'service', id: node.id });
        }}
        onEdgeClick={(_, edge) => {
          labStore.getState().select({ type: 'edge', id: edge.id });
        }}
        onPaneClick={() => {
          labStore.getState().select(null);
        }}
        onNodeDragStop={(_, node) => {
          labStore.getState().moveNode(node.id, node.position);
          setDragging((prev) => {
            const rest = { ...prev };
            Reflect.deleteProperty(rest, node.id);
            return rest;
          });
        }}
        // connectionRadius can snap to the source's own handle, so the card under the cursor wins
        // and onConnectEnd is the only place a connection is made.
        onConnectEnd={(event, state) => {
          if (!state.fromNode) return;
          const point = 'changedTouches' in event ? event.changedTouches[0] : event;
          if (!point) return;
          const cardId = document
            .elementFromPoint(point.clientX, point.clientY)
            ?.closest('.react-flow__node')
            ?.getAttribute('data-id');
          const targetId = cardId ?? (state.isValid === true ? state.toNode?.id : undefined);
          if (targetId && targetId !== state.fromNode.id) {
            labStore.getState().connect(state.fromNode.id, targetId);
          }
        }}
        isValidConnection={(c) => c.source !== c.target}
        connectionRadius={80}
        deleteKeyCode={null}
        nodesConnectable
        fitView
        fitViewOptions={fitOptions}
        forceColorMode="dark"
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.5} />
        <Controls showInteractive={false} />
        <MiniMap pannable zoomable className="max-md:!hidden" />
      </ReactFlow>
      {isEmpty && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="pointer-events-auto space-y-3 rounded-xl border border-white/10 bg-[#11111a]/90 px-6 py-5 text-center">
            <p className="text-sm text-white/60">
              Add a service from the <span className="max-md:hidden">left panel</span>
              <span className="md:hidden">+ button</span> or start from a template
            </p>
            <button
              type="button"
              className="rounded-md bg-violet-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-violet-500"
              onClick={onOpenTemplates}
            >
              Browse templates
            </button>
            <button
              type="button"
              className="ml-2 rounded-md border border-white/10 px-3 py-1.5 text-sm text-white/80 hover:bg-white/5"
              onClick={startDemo}
            >
              Watch 60-second demo
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
