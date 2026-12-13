import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  Panel,
  ReactFlow,
  useReactFlow,
  type OnNodesChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Position } from '../../engine';
import { labStore, useLab } from '../../store';
import type { Selection } from '../../store/labStore';
import { usePathHighlight } from '../analysis';
import { useMissionFit } from '../missions/useMissionFit';
import { edgeRps, edgeWidth } from '../simulate/liveStats';
import { useSim } from '../simulate/simStore';
import { PATH_COLOR, linkKey } from '../tracePath';
import {
  layoutTopology,
  type TopologyFlowNode,
  type TopologyLayout,
  UNDEPLOYED_ID,
} from './layout';
import {
  CloudflareNode,
  HostNode,
  InternetNode,
  K8sNodeNode,
  NetworkNode,
  RegionNode,
  TopologyServiceNode,
  UndeployedNode,
  ZoneNode,
} from './nodes';
import { PacketOverlay } from './PacketOverlay';
import { PolicyEdge } from './PolicyEdge';

const NODE_TYPES = {
  internet: InternetNode,
  region: RegionNode,
  undeployed: UndeployedNode,
  host: HostNode,
  service: TopologyServiceNode,
  k8sNode: K8sNodeNode,
  network: NetworkNode,
  zone: ZoneNode,
  cloudflare: CloudflareNode,
};

const EDGE_TYPES = { policy: PolicyEdge };

const SELECTABLE: Record<string, Selection['type'] | undefined> = {
  service: 'service',
  host: 'host',
  network: 'network',
  zone: 'dnsZone',
};

function selectionOf(node: TopologyFlowNode): Selection | null {
  const type = SELECTABLE[node.type];
  const prefix = `${node.type}:`;
  if (type === undefined || !node.id.startsWith(prefix)) return null;
  return { type, id: node.id.slice(prefix.length) };
}

function isSelected(node: TopologyFlowNode, selection: Selection | null): boolean {
  if (!selection) return false;
  const own = selectionOf(node);
  return own?.type === selection.type && own.id === selection.id;
}

const REFIT_MS = 250;

// Parent ids are part of the signature so placing or unplacing a service refits too.
const structureOf = (layout: TopologyLayout): string =>
  layout.nodes
    .map((node) => `${node.id}>${node.parentId ?? ''}`)
    .sort()
    .join(',');

export function TopologyCanvas() {
  const { fitView } = useReactFlow();
  const fitOptions = useMissionFit();
  const panelOpen = useLab((s) => s.bottomPanel.open);
  const structure = useRef<string | null>(null);
  const panelWasOpen = useRef(panelOpen);
  const graph = useLab((s) => s.project?.graph);
  const selection = useLab((s) => s.selection);
  const highlight = usePathHighlight(true);
  const stats = useSim((s) => s.stats);
  const [layout, setLayout] = useState<TopologyLayout | null>(null);
  const [showDependencies, setShowDependencies] = useState(true);
  const [showPolicies, setShowPolicies] = useState(false);
  // While a card is dragged its position lives here; the drop either moves the service or snaps it back.
  const [dragging, setDragging] = useState<Record<string, Position>>({});

  useEffect(() => {
    if (!graph) return;
    let stale = false;
    layoutTopology(graph)
      .then((next) => {
        if (!stale) setLayout(next);
      })
      .catch(() => {
        labStore.getState().showToast('error', 'The topology layout failed.');
      });
    return () => {
      stale = true;
    };
  }, [graph]);

  // Pure edits keep the viewport, so the user's own pan and zoom is not fought.
  useEffect(() => {
    if (!layout) return;
    const next = structureOf(layout);
    const previous = structure.current;
    structure.current = next;
    if (previous === null || previous === next) return;
    const timer = setTimeout(() => {
      void fitView({ ...fitOptions, duration: REFIT_MS });
    }, 50);
    return () => {
      clearTimeout(timer);
    };
  }, [layout, fitView, fitOptions]);

  useEffect(() => {
    if (panelWasOpen.current === panelOpen) return;
    panelWasOpen.current = panelOpen;
    const timer = setTimeout(() => {
      void fitView({ ...fitOptions, duration: REFIT_MS });
    }, 50);
    return () => {
      clearTimeout(timer);
    };
  }, [panelOpen, fitView, fitOptions]);

  const nodes = useMemo<TopologyFlowNode[]>(
    () =>
      (layout?.nodes ?? []).map((node) => {
        const shared = {
          position: dragging[node.id] ?? node.position,
          selected: isSelected(node, selection),
        };
        return node.type === 'service'
          ? { ...node, ...shared, data: { ...node.data, denied: node.data.denied && showPolicies } }
          : { ...node, ...shared };
      }),
    [layout, dragging, selection, showPolicies],
  );

  const edges = useMemo(
    () =>
      (layout?.edges ?? []).map((edge) => {
        const onPath = highlight?.links.get(linkKey(edge.source, edge.target));
        const rps =
          stats && edge.data?.kind === 'dependency'
            ? edgeRps(
                stats,
                edge.source.slice('service:'.length),
                edge.target.slice('service:'.length),
              )
            : null;
        return {
          ...edge,
          hidden:
            (edge.data?.kind === 'dependency' && !showDependencies && !onPath) ||
            (edge.data?.kind === 'policy' && !showPolicies),
          selected: selection?.type === 'edge' && selection.id === edge.id,
          ...(rps !== null && !onPath && { style: { ...edge.style, strokeWidth: edgeWidth(rps) } }),
          ...(onPath && {
            animated: true,
            style: { ...edge.style, stroke: PATH_COLOR[onPath], strokeWidth: 3 },
          }),
        };
      }),
    [layout, showDependencies, showPolicies, selection, highlight, stats],
  );

  const onNodesChange: OnNodesChange<TopologyFlowNode> = (changes) => {
    for (const change of changes.toArray()) {
      if (change.type === 'position' && change.position) {
        const { id, position } = change;
        setDragging((prev) => ({ ...prev, [id]: position }));
      }
    }
  };

  const isEmpty = !graph || (graph.nodes.length === 0 && graph.hosts.length === 0);

  return (
    <div className="relative h-full w-full">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        onNodesChange={onNodesChange}
        onNodeClick={(_, node) => {
          const next = selectionOf(node);
          if (!next) return;
          // Switching first, because it drops a selection that belongs to another environment.
          if (node.type === 'service') {
            labStore.getState().setActiveEnvironment(node.data.environmentId);
          }
          labStore.getState().select(next);
        }}
        onEdgeClick={(_, edge) => {
          if (edge.data?.kind === 'dependency') {
            labStore.getState().select({ type: 'edge', id: edge.id });
          }
        }}
        onPaneClick={() => {
          labStore.getState().select(null);
        }}
        onNodeDragStop={(event, node) => {
          setDragging((prev) => {
            const rest = { ...prev };
            Reflect.deleteProperty(rest, node.id);
            return rest;
          });
          const point = 'changedTouches' in event ? event.changedTouches[0] : event;
          if (!point || !node.id.startsWith('service:')) return;
          const serviceId = node.id.slice('service:'.length);
          // The dragged card sits under the cursor, so it is skipped when looking for the drop target.
          const targetId = document
            .elementsFromPoint(point.clientX, point.clientY)
            .map((element) => element.closest('.react-flow__node')?.getAttribute('data-id'))
            .find(
              (id) =>
                id !== null &&
                id !== undefined &&
                id !== node.id &&
                (id === UNDEPLOYED_ID || id.startsWith('host:')),
            );
          if (targetId === undefined || targetId === null) return;
          const store = labStore.getState();
          const current = store.project?.graph.nodes.find((n) => n.id === serviceId)?.placement;
          if (targetId === UNDEPLOYED_ID) {
            if (current) store.unplaceService(serviceId);
          } else if (current?.hostId !== targetId.slice('host:'.length)) {
            store.placeService(serviceId, targetId.slice('host:'.length));
          }
        }}
        nodesConnectable={false}
        deleteKeyCode={null}
        fitView
        fitViewOptions={fitOptions}
        minZoom={0.2}
        forceColorMode="dark"
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.5} />
        <Controls showInteractive={false} />
        <MiniMap pannable zoomable className="max-md:!hidden" />
        <PacketOverlay />
        <Panel position="top-right" className="flex flex-col items-end gap-1.5">
          <label className="flex cursor-pointer items-center gap-2 rounded-md border border-white/10 bg-[#11111a]/90 px-2.5 py-1.5 text-xs text-white/70">
            <input
              type="checkbox"
              className="size-3.5 accent-violet-500"
              checked={showDependencies}
              onChange={(event) => {
                setShowDependencies(event.target.checked);
              }}
            />
            Show dependencies
          </label>
          <label className="flex cursor-pointer items-center gap-2 rounded-md border border-white/10 bg-[#11111a]/90 px-2.5 py-1.5 text-xs text-white/70">
            <input
              type="checkbox"
              className="size-3.5 accent-violet-500"
              checked={showPolicies}
              onChange={(event) => {
                setShowPolicies(event.target.checked);
              }}
            />
            Show policies
          </label>
        </Panel>
      </ReactFlow>
      {isEmpty && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <p className="rounded-xl border border-white/10 bg-[#11111a]/90 px-6 py-4 text-sm text-white/60">
            Add a server from the <span className="max-md:hidden">left panel</span>
            <span className="md:hidden">+ button</span> or start from a template
          </p>
        </div>
      )}
    </div>
  );
}
