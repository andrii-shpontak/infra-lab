import { Handle, Position, type NodeProps } from '@xyflow/react';
import {
  Boxes,
  Cloud,
  Database,
  Globe,
  Network,
  Scale,
  Server,
  ShieldX,
  TriangleAlert,
} from 'lucide-react';
import { labStore, useActiveEnvironment, useLab } from '../../store';
import { usePathHighlight } from '../analysis';
import { EnvChip } from '../environments/EnvChip';
import { liveBadge, TONE_BORDER, TONE_TEXT } from '../simulate/liveStats';
import { useSim } from '../simulate/simStore';
import { STATUS_RING } from '../tracePath';
import type {
  CloudflareFlowNode,
  HostFlowNode,
  InternetFlowNode,
  K8sNodeFlowNode,
  K8sPod,
  NetworkFlowNode,
  RegionFlowNode,
  ServiceFlowNode,
  ZoneFlowNode,
} from './layout';

const handleClass = '!pointer-events-none !size-1 !border-0 !bg-transparent';

function Handles() {
  return (
    <>
      <Handle type="target" position={Position.Top} isConnectable={false} className={handleClass} />
      <Handle
        type="source"
        position={Position.Bottom}
        isConnectable={false}
        className={handleClass}
      />
    </>
  );
}

function useRing(id: string, selected: boolean): string {
  const status = usePathHighlight(true)?.statuses.get(id);
  if (status) return STATUS_RING[status];
  return selected ? 'border-violet-500 ring-1 ring-violet-500/60' : 'border-white/10';
}

export function InternetNode({ id, selected }: NodeProps<InternetFlowNode>) {
  const ringClass = useRing(id, selected);
  return (
    <div
      className={`flex h-full w-full items-center justify-center gap-2 rounded-full border bg-sky-500/10 text-sm text-sky-200 ${ringClass}`}
    >
      <Globe className="size-4" />
      Internet
      <Handles />
    </div>
  );
}

export function RegionNode({ data }: NodeProps<RegionFlowNode>) {
  return (
    <div className="h-full w-full rounded-2xl border border-dashed border-white/15 bg-white/[0.02]">
      <p className="flex items-center gap-2 px-4 pt-2.5 text-xs font-semibold tracking-wide text-white/45">
        <Cloud className="size-3.5" />
        {data.title}
      </p>
    </div>
  );
}

export function UndeployedNode() {
  return (
    <div className="h-full w-full rounded-2xl border border-dashed border-white/15 bg-white/[0.02]">
      <p className="px-4 pt-2.5 text-xs font-semibold uppercase tracking-wide text-white/45">
        Not deployed
      </p>
      <p className="px-4 pt-1 text-[11px] text-white/30">Drop a service here to unplace it</p>
    </div>
  );
}

const HOST_ICON = {
  server: Server,
  'load-balancer': Scale,
  'managed-database': Database,
  'kubernetes-cluster': Boxes,
};
const HOST_TINT = {
  server: 'text-violet-300',
  'load-balancer': 'text-sky-300',
  'managed-database': 'text-amber-300',
  'kubernetes-cluster': 'text-blue-300',
};
const HOST_BORDER = {
  server: 'bg-[#151522]',
  'load-balancer': 'bg-sky-500/[0.07]',
  'managed-database': 'bg-amber-500/[0.07]',
  'kubernetes-cluster': 'bg-blue-500/[0.07]',
};

export function HostNode({ id, data, selected }: NodeProps<HostFlowNode>) {
  const ringClass = useRing(id, selected);
  const down = useSim((s) => s.stats?.downHosts.has(id.slice('host:'.length)) ?? false);
  const Icon = HOST_ICON[data.kind];
  return (
    <div
      className={`h-full w-full rounded-xl border ${HOST_BORDER[data.kind]} ${
        down ? 'border-red-500 ring-2 ring-red-500/60' : ringClass
      }`}
    >
      <div className="space-y-1 px-3.5 pt-3">
        <p className="flex items-center gap-2 truncate font-mono text-sm font-semibold text-white">
          <Icon className={`size-4 shrink-0 ${down ? 'text-red-400' : HOST_TINT[data.kind]}`} />
          {data.name}
          {down && <span className="text-xs font-semibold text-red-400">down</span>}
        </p>
        <p className="truncate text-xs text-white/50">{data.subtitle}</p>
        {data.endpoint !== null && (
          <p className="truncate font-mono text-[11px] text-white/40" title={data.endpoint}>
            {data.endpoint}
          </p>
        )}
        <div className="flex flex-wrap gap-1 pt-0.5">
          {data.badges.map((badge) => (
            <span
              key={badge}
              className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[11px] text-white/65"
            >
              {badge}
            </span>
          ))}
        </div>
      </div>
      <Handles />
    </div>
  );
}

export function TopologyServiceNode({ id, data, selected }: NodeProps<ServiceFlowNode>) {
  const ringClass = useRing(id, selected);
  const conflicted = data.conflicts.length > 0;
  const active = useActiveEnvironment();
  const multiple = useLab((s) => (s.project?.graph.environments.length ?? 0) > 1);
  const foreign = multiple && data.environmentId !== active?.id;
  const sample = useSim((s) => s.stats?.services.get(id.slice('service:'.length)));
  const badge = sample ? liveBadge(sample) : null;
  return (
    <div
      className={`h-full w-full cursor-grab overflow-hidden rounded-lg border bg-[#11111a] px-3 py-2 ${
        foreign ? 'opacity-50 hover:opacity-90' : ''
      } ${
        conflicted
          ? 'border-red-500/80'
          : badge && !ringClass.includes('ring-')
            ? TONE_BORDER[badge.tone]
            : ringClass
      } ${selected && conflicted ? 'ring-1 ring-red-500/60' : ''}`}
    >
      <div className="flex h-9 flex-col justify-center">
        <p className="truncate font-mono text-sm font-semibold text-white">{data.name}</p>
        {badge ? (
          <p className={`truncate font-mono text-[11px] ${TONE_TEXT[badge.tone]}`}>{badge.text}</p>
        ) : (
          <p className="flex items-center gap-1.5 text-[11px] text-white/40">
            {data.kind}
            {data.k8sChip !== null && (
              <span
                title="Kubernetes Service type"
                className="rounded bg-blue-400/20 px-1.5 font-mono text-[10px] text-blue-100"
              >
                {data.k8sChip}
              </span>
            )}
            {data.denied && (
              <span
                title="Default deny: a NetworkPolicy without rules selects this service"
                className="flex items-center gap-0.5 rounded bg-red-500/20 px-1.5 font-mono text-[10px] font-semibold text-red-300"
              >
                <ShieldX className="size-3" />
                deny
              </span>
            )}
            {multiple && data.environment && (
              <EnvChip name={data.environment.name} tier={data.environment.tier} />
            )}
          </p>
        )}
      </div>
      {(data.networks.length > 0 || data.publishes.length > 0 || conflicted) && (
        <div className="mt-1.5 space-y-0 font-mono text-[11px]">
          {data.networks.map((line) => (
            <p key={line} className="h-4 truncate text-white/55">
              {line}
            </p>
          ))}
          {data.publishes.map((line) => (
            <p key={line} className="h-4 truncate text-sky-300">
              {line}
            </p>
          ))}
          {data.conflicts.map((line) => (
            <p
              key={line}
              title={line}
              className="flex h-4 items-center gap-1 truncate text-red-400"
            >
              <TriangleAlert className="size-3 shrink-0" />
              <span className="truncate">{line}</span>
            </p>
          ))}
        </div>
      )}
      <Handles />
    </div>
  );
}

function groupPods(pods: K8sPod[]): { pod: K8sPod; count: number }[] {
  const groups = new Map<string, { pod: K8sPod; count: number }>();
  for (const pod of pods) {
    const group = groups.get(pod.serviceId);
    if (group) group.count += 1;
    else groups.set(pod.serviceId, { pod, count: 1 });
  }
  return [...groups.values()];
}

export function K8sNodeNode({ data }: NodeProps<K8sNodeFlowNode>) {
  const down = useSim((s) =>
    s.downNodes.some((n) => n.hostId === data.hostId && n.nodeIndex === data.index),
  );
  return (
    <div
      className={`h-full w-full rounded-lg border bg-[#0e1220] px-2.5 pt-1.5 ${
        down ? 'border-red-500 ring-1 ring-red-500/60' : 'border-blue-400/30'
      }`}
    >
      <p className="flex items-center gap-1.5 truncate font-mono text-[11px] font-semibold text-blue-100">
        <Server className="size-3 shrink-0" />
        <span className="truncate">{data.name}</span>
        {down && <span className="text-red-400">down</span>}
      </p>
      <p className="truncate text-[10px] text-white/40">
        {data.cpu} vCPU · {data.memoryMb} MB
      </p>
      <ul className="mt-1 grid grid-cols-2 gap-1">
        {groupPods(data.pods).map(({ pod, count }) => (
          <li key={pod.serviceId}>
            <button
              type="button"
              title={`${String(count)} pod(s) of ${pod.name} (${pod.environmentName})`}
              className="nodrag nopan block h-[22px] w-full truncate rounded border border-white/10 bg-white/[0.06] px-1.5 text-left font-mono text-[11px] text-white/80 hover:border-violet-400/60"
              onClick={(event) => {
                event.stopPropagation();
                const store = labStore.getState();
                const node = store.project?.graph.nodes.find((n) => n.id === pod.serviceId);
                if (node) store.setActiveEnvironment(node.environmentId);
                store.select({ type: 'service', id: pod.serviceId });
              }}
            >
              {count > 1 ? `${pod.name} ×${String(count)}` : pod.name}
            </button>
          </li>
        ))}
        {data.pods.length === 0 && (
          <li className="col-span-2 text-[10px] text-white/30">No pods</li>
        )}
      </ul>
      <Handles />
    </div>
  );
}

export function NetworkNode({ id, data, selected }: NodeProps<NetworkFlowNode>) {
  const ringClass = useRing(id, selected);
  return (
    <div
      className={`flex h-full w-full flex-col justify-center rounded-xl border bg-emerald-500/10 px-3.5 ${ringClass}`}
    >
      <p className="flex items-center gap-2 truncate font-mono text-sm font-semibold text-emerald-200">
        <Network className="size-4 shrink-0" />
        {data.name}
        {data.internetGateway && (
          <span
            title="Internet gateway attached"
            className="ml-auto rounded bg-sky-400/20 px-1.5 py-0.5 text-[10px] font-semibold text-sky-200"
          >
            IGW
          </span>
        )}
      </p>
      <p className="truncate font-mono text-xs text-white/55">{data.summary}</p>
      {data.subnets.length > 0 && (
        <ul className="mt-1.5 space-y-0.5">
          {data.subnets.map((subnet) => (
            <li
              key={subnet.id}
              className={`flex h-[18px] items-center gap-1.5 rounded px-1.5 font-mono text-[10px] ${
                subnet.isPublic
                  ? 'bg-emerald-400/20 text-emerald-100'
                  : 'bg-sky-400/15 text-sky-100'
              }`}
            >
              <span className="min-w-0 flex-1 truncate">{subnet.text}</span>
              {subnet.nat && (
                <span
                  title="NAT gateway"
                  className="rounded bg-amber-400/25 px-1 text-[9px] font-semibold text-amber-100"
                >
                  NAT
                </span>
              )}
              <span>{subnet.isPublic ? 'public' : 'private'}</span>
            </li>
          ))}
        </ul>
      )}
      <Handles />
    </div>
  );
}

export function CloudflareNode({ data }: NodeProps<CloudflareFlowNode>) {
  return (
    <div className="h-full w-full overflow-hidden rounded-xl border border-orange-400/40 bg-orange-500/10 px-3.5 py-2.5">
      <p className="flex items-center gap-2 text-sm font-semibold text-orange-200">
        <Cloud className="size-4 shrink-0" />
        Cloudflare edge
      </p>
      <ul className="mt-1.5 space-y-1">
        {data.zones.map((zone) => (
          <li key={zone.id} className="h-[34px]">
            <p className="truncate font-mono text-[11px] text-white/70">{zone.domain}</p>
            <p className="flex flex-wrap gap-1">
              {zone.chips.map((chip) => (
                <span
                  key={chip}
                  className="rounded bg-orange-400/20 px-1.5 text-[10px] text-orange-100"
                >
                  {chip}
                </span>
              ))}
            </p>
          </li>
        ))}
      </ul>
      <Handles />
    </div>
  );
}

export function ZoneNode({ id, data, selected }: NodeProps<ZoneFlowNode>) {
  const ringClass = useRing(id, selected);
  return (
    <div
      className={`h-full w-full overflow-hidden rounded-xl border bg-[#11111a] px-3.5 py-2.5 ${ringClass}`}
    >
      <p className="flex items-center gap-2 truncate font-mono text-sm font-semibold text-white">
        <Globe className="size-4 shrink-0 text-orange-300" />
        {data.domain}
        <span className="ml-auto text-[11px] font-normal text-white/40">{data.provider}</span>
      </p>
      <div className="mt-2 font-mono text-[11px]">
        {data.records.length === 0 && <p className="h-4 text-white/35">No records</p>}
        {data.records.map((record) => (
          <p
            key={record.id}
            className={`h-4 truncate ${record.warn ? 'text-amber-300' : 'text-white/60'}`}
            title={record.warn ? 'No server in this project has this IP' : undefined}
          >
            {record.text}
          </p>
        ))}
      </div>
      <Handles />
    </div>
  );
}
