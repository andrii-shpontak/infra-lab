import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { Box, Database, Network, TriangleAlert, Zap } from 'lucide-react';
import { useMemo } from 'react';
import { containerState, resolveNodeVariables, type InfraNode } from '../engine';
import { useLab } from '../store';
import { usePathHighlight } from './analysis';
import { describeProblem } from './problems';
import { liveBadge, TONE_BORDER, TONE_TEXT } from './simulate/liveStats';
import { useSim } from './simulate/simStore';
import { PATH_RING } from './tracePath';

export type ServiceFlowNode = Node<{ nodeId: string }, 'service'>;

function NodeIcon({ node }: { node: InfraNode }) {
  if (node.kind === 'app') return <Box className="size-4" />;
  if (node.kind === 'proxy') return <Network className="size-4" />;
  return node.engine === 'redis' ? <Zap className="size-4" /> : <Database className="size-4" />;
}

function subtitleFor(node: InfraNode): string {
  switch (node.kind) {
    case 'app':
      return node.source.type === 'image'
        ? node.source.image
        : node.source.repo || 'git repository';
    case 'database':
      return `${node.engine} ${node.version}`;
    case 'proxy':
      return node.engine;
  }
}

export function ServiceNode({ id, data, selected }: NodeProps<ServiceFlowNode>) {
  const graph = useLab((s) => s.project?.graph);
  const pathStatus = usePathHighlight(false)?.statuses.get(`service:${id}`);
  const node = graph?.nodes.find((n) => n.id === data.nodeId);
  const sample = useSim((s) => s.stats?.services.get(data.nodeId));
  const hostDown = useSim((s) => s.stats?.downHosts.has(node?.placement?.hostId ?? '') ?? false);
  const badge = sample ? liveBadge(sample) : null;
  const hostName = graph?.hosts.find((h) => h.id === node?.placement?.hostId)?.name;
  const problems = useMemo(
    () =>
      graph && node
        ? resolveNodeVariables(graph, node.id).flatMap((variable) =>
            variable.problems.map(describeProblem),
          )
        : [],
    [graph, node],
  );
  const restarting = useMemo(
    () => (graph && node ? containerState(graph, node) : null),
    [graph, node],
  );
  if (!node) return null;
  const crashLabel =
    restarting?.status !== 'restarting'
      ? null
      : restarting.reason === 'disk-full'
        ? 'ENOSPC'
        : 'OOMKilled';

  return (
    <div
      className={`w-[220px] rounded-xl border bg-[#11111a] p-3 shadow-lg ${
        pathStatus
          ? PATH_RING[pathStatus]
          : selected
            ? 'border-violet-500 ring-1 ring-violet-500/60'
            : hostDown || crashLabel !== null
              ? 'border-red-500/80'
              : badge
                ? TONE_BORDER[badge.tone]
                : 'border-white/10'
      }`}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!size-2.5 !border-0 !bg-violet-400"
      />
      <div className="flex items-center gap-2.5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-violet-500/15 text-violet-300">
          <NodeIcon node={node} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-mono text-sm font-semibold text-white">{node.name}</p>
          <p className="truncate text-xs text-white/45">{subtitleFor(node)}</p>
        </div>
        {node.kind === 'app' && node.replicas > 1 && (
          <span className="rounded-md bg-white/10 px-1.5 py-0.5 text-xs text-white/70">
            ×{node.replicas}
          </span>
        )}
        {problems.length > 0 && (
          <span title={problems.join('\n')} className="text-amber-400">
            <TriangleAlert className="size-4" aria-label="Variable problems" />
          </span>
        )}
      </div>
      <p
        className={`mt-2 truncate font-mono text-[11px] ${hostName ? 'text-violet-300/80' : 'text-white/35'}`}
      >
        {hostName ? `on ${hostName}` : 'not deployed'}
      </p>
      {hostDown ? (
        <p className="mt-1 font-mono text-[11px] font-semibold text-red-400">down</p>
      ) : crashLabel !== null ? (
        <p
          title={restarting?.status === 'restarting' ? restarting.title : undefined}
          className="mt-1 font-mono text-[11px] font-semibold text-red-400"
        >
          restarting: {crashLabel}
        </p>
      ) : (
        badge && (
          <p className={`mt-1 truncate font-mono text-[11px] ${TONE_TEXT[badge.tone]}`}>
            {badge.text}
          </p>
        )
      )}
      {node.listen.length > 0 && (
        <div className="mt-2.5 flex flex-wrap gap-1">
          {node.listen.map((listen, index) => (
            <span
              key={`${String(listen.port)}-${String(index)}`}
              className="rounded bg-white/5 px-1.5 py-0.5 font-mono text-[11px] text-white/55"
            >
              :{listen.port}
            </span>
          ))}
        </div>
      )}
      <Handle
        type="source"
        position={Position.Right}
        className="!size-2.5 !border-0 !bg-violet-400"
      />
    </div>
  );
}
