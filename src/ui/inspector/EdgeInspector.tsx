import { connectionRequest, deriveEdges } from '../../engine';
import { labStore, useLab } from '../../store';
import { CloseSheetButton, inspectorFrame } from './InspectorShell';

export function EdgeInspector({ edgeId }: { edgeId: string }) {
  const graph = useLab((s) => s.project?.graph);
  if (!graph) return null;
  const edge = deriveEdges(graph).find((e) => e.id === edgeId);
  const source = graph.nodes.find((n) => n.id === edge?.sourceId);
  const target = graph.nodes.find((n) => n.id === edge?.targetId);
  if (!edge || !source || !target) return null;
  const request = connectionRequest(graph, edge);

  return (
    <aside className={inspectorFrame}>
      <div className="flex items-center gap-2 border-b border-white/10 px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="text-xs uppercase tracking-wide text-white/40">{edge.kind} dependency</p>
          <h2 className="truncate font-mono text-base font-semibold">
            {source.name} → {target.name}
          </h2>
        </div>
        <CloseSheetButton />
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-white/55">
            {edge.kind === 'reference' ? 'Variables' : 'Routes'}
          </p>
          <ul className="space-y-1">
            {edge.labels.map((label) => (
              <li key={label} className="font-mono text-sm text-white/80">
                {label}
              </li>
            ))}
          </ul>
        </div>
        <button
          type="button"
          disabled={request === null}
          className="rounded-md bg-violet-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-violet-500 disabled:opacity-40"
          onClick={() => {
            if (request) labStore.getState().openTrace(request);
          }}
        >
          Trace this connection
        </button>
        {request === null && (
          <p className="text-xs text-white/45">
            There is nothing to trace: {source.name} has no address for {target.name}.
          </p>
        )}
      </div>
    </aside>
  );
}
