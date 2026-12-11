import { CircleAlert, CircleCheck, Lightbulb, TriangleAlert, XCircle } from 'lucide-react';
import type { AuditSeverity, HopStatus, InfraGraph, TraceSource } from '../../engine';

export function HopIcon({ status }: { status: HopStatus }) {
  if (status === 'pass') return <CircleCheck className="size-4 shrink-0 text-emerald-400" />;
  if (status === 'warn') return <TriangleAlert className="size-4 shrink-0 text-amber-400" />;
  return <XCircle className="size-4 shrink-0 text-red-400" />;
}

export function SeverityIcon({
  severity,
  className,
}: {
  severity: AuditSeverity;
  className?: string;
}) {
  const size = className ?? 'size-4 shrink-0';
  if (severity === 'error') return <CircleAlert className={`${size} text-red-400`} />;
  if (severity === 'warning') return <TriangleAlert className={`${size} text-amber-400`} />;
  return <Lightbulb className={`${size} text-sky-300`} />;
}

export function DocsLink({ url }: { url: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="text-xs text-violet-300 underline hover:text-violet-200"
    >
      Docs
    </a>
  );
}

export function sourceLabel(graph: InfraGraph, source: TraceSource): string {
  switch (source.kind) {
    case 'internet':
      return 'Internet';
    case 'laptop':
      return 'My laptop';
    case 'service':
      return graph.nodes.find((n) => n.id === source.nodeId)?.name ?? 'Unknown service';
    case 'host':
      return `Shell on ${graph.hosts.find((h) => h.id === source.hostId)?.name ?? 'unknown server'}`;
  }
}

export const plural = (count: number, noun: string): string =>
  `${String(count)} ${noun}${count === 1 ? '' : 's'}`;
