import type { InfraGraph, MatrixAccess } from '../../engine';
import { labStore, useLab } from '../../store';
import { useMatrix } from '../analysis';
import { HelpTip } from '../HelpTip';
import { sourceLabel } from './shared';

const ACCESS_CHIPS: Record<MatrixAccess, { text: string; className: string }> = {
  public: { text: 'public', className: 'bg-orange-500/20 text-orange-300' },
  'via-proxy': { text: 'proxy', className: 'bg-emerald-500/20 text-emerald-300' },
  'private-network': { text: 'private', className: 'bg-blue-500/20 text-blue-300' },
  'docker-dns': { text: 'docker', className: 'bg-cyan-500/20 text-cyan-300' },
};

const LEGEND: { text: string; className: string; meaning: string }[] = [
  { ...ACCESS_CHIPS.public, meaning: 'reachable from the internet (red for databases)' },
  { ...ACCESS_CHIPS['via-proxy'], meaning: 'only through a reverse proxy' },
  { ...ACCESS_CHIPS['private-network'], meaning: 'over a private network' },
  { ...ACCESS_CHIPS['docker-dns'], meaning: 'by service name on a shared Docker network' },
];

const chipBase = 'rounded px-1.5 py-0.5 font-mono text-[11px]';

function isDatabase(graph: InfraGraph, nodeId: string): boolean {
  return graph.nodes.find((n) => n.id === nodeId)?.kind === 'database';
}

export function ReachabilityPanel() {
  const graph = useLab((s) => s.project?.graph);
  const matrix = useMatrix();
  if (!graph || !matrix) return null;

  if (matrix.columns.length === 0) {
    return (
      <p className="p-4 text-sm text-white/50">
        No deployed service listens on a port yet. Deploy a service to see who can reach it.
      </p>
    );
  }

  const nameOf = (nodeId: string): string => graph.nodes.find((n) => n.id === nodeId)?.name ?? '?';

  return (
    <div className="space-y-3 p-4">
      <p className="flex items-center gap-1.5 text-xs text-white/55">
        Who can reach what
        <HelpTip topic="reachabilityMatrix" />
      </p>
      <div className="overflow-x-auto">
        <table className="border-separate border-spacing-0 text-sm">
          <thead>
            <tr>
              <th className="px-2 py-1 text-left text-xs font-medium text-white/45">From</th>
              {matrix.columns.map((column) => (
                <th
                  key={`${column.nodeId}:${String(column.port)}`}
                  className="px-2 py-1 text-left font-mono text-xs font-medium text-white/65"
                >
                  {nameOf(column.nodeId)}:{column.port}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matrix.sources.map((source, row) => (
              <tr key={sourceLabel(graph, source)}>
                <th className="whitespace-nowrap border-t border-white/5 px-2 py-1.5 text-left font-mono text-xs font-medium text-white/65">
                  {sourceLabel(graph, source)}
                </th>
                {matrix.columns.map((column, col) => {
                  const cell = matrix.cells[row]?.[col] ?? null;
                  return (
                    <td
                      key={`${column.nodeId}:${String(column.port)}`}
                      className="border-t border-white/5 px-2 py-1.5"
                    >
                      {cell === null ? null : (
                        <Cell
                          access={cell.access}
                          title={cell.request?.target}
                          danger={isDatabase(graph, column.nodeId)}
                          onClick={
                            cell.request
                              ? () => {
                                  if (cell.request) labStore.getState().openTrace(cell.request);
                                }
                              : undefined
                          }
                        />
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-white/50">
        {LEGEND.map((item) => (
          <span key={item.text} className="flex items-center gap-1.5">
            <span className={`${chipBase} ${item.className}`}>{item.text}</span>
            {item.meaning}
          </span>
        ))}
        <span className="flex items-center gap-1.5">
          <span className={`${chipBase} bg-white/5 text-white/35`}>—</span>
          not reachable
        </span>
      </div>
      <p className="text-xs text-white/40">
        Services that are not deployed to a server are left out. Click a cell to trace it.
      </p>
    </div>
  );
}

function Cell({
  access,
  title,
  danger,
  onClick,
}: {
  access: MatrixAccess | null;
  title: string | undefined;
  danger: boolean;
  onClick: (() => void) | undefined;
}) {
  const chip = access === null ? null : ACCESS_CHIPS[access];
  const className =
    access === 'public' && danger
      ? 'bg-red-500/25 text-red-300'
      : (chip?.className ?? 'bg-white/5 text-white/35');
  return (
    <button
      type="button"
      title={title}
      disabled={onClick === undefined}
      className={`${chipBase} ${className} enabled:hover:brightness-125`}
      onClick={onClick}
    >
      {chip?.text ?? '—'}
    </button>
  );
}
