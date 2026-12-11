import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  nodeLabel,
  suggestTargets,
  type InfraGraph,
  type TraceHop,
  type TraceOutcome,
} from '../../engine';
import { labStore, useActiveEnvironment, useLab } from '../../store';
import { useTraceResult } from '../analysis';
import { inputClass } from '../fields';
import { HelpTip } from '../HelpTip';
import { showLocation } from '../navigation';
import { HOP_LAYERS } from './hopLayers';
import { DocsLink, HopIcon } from './shared';
import { formFromRequest, sourceFor, type SourceChoice } from './traceForm';

const MAX_CHIPS = 6;

function reachedName(
  graph: InfraGraph,
  outcome: Extract<TraceOutcome, { kind: 'reached' }>,
): string {
  const { target } = outcome;
  if (target.type === 'service') {
    const node = graph.nodes.find((n) => n.id === target.id);
    return node ? nodeLabel(graph, node) : target.id;
  }
  return graph.hosts.find((h) => h.id === target.id)?.name ?? target.id;
}

function Hop({
  hop,
  highlight = false,
  liRef,
}: {
  hop: TraceHop;
  highlight?: boolean;
  liRef?: RefObject<HTMLLIElement | null>;
}) {
  const { at } = hop;
  const layer = HOP_LAYERS[hop.layer];
  const body = (
    <>
      <HopIcon status={hop.status} />
      <div className="min-w-0 flex-1 space-y-1 text-left">
        <p className="flex items-center gap-2 text-sm text-white/90">
          <span
            title={layer.explanation}
            className="flex shrink-0 items-center gap-1 rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-white/55"
          >
            <layer.icon className="size-3" />
            {layer.label}
          </span>
          <span className="min-w-0">{hop.title}</span>
        </p>
        <p className="text-xs text-white/55">{hop.detail}</p>
        {hop.fix && <p className="text-xs text-amber-200/80">Fix: {hop.fix}</p>}
      </div>
    </>
  );
  return (
    <li
      ref={liRef}
      className={`flex items-start gap-1 px-4 py-2 ${highlight ? 'bg-red-500/[0.06]' : ''}`}
    >
      {at ? (
        <button
          type="button"
          className="flex min-w-0 flex-1 gap-3 rounded text-left hover:bg-white/[0.03]"
          onClick={() => {
            showLocation(at);
          }}
        >
          {body}
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 gap-3">{body}</div>
      )}
      {hop.docsUrl && <DocsLink url={hop.docsUrl} />}
    </li>
  );
}

export function TracePanel() {
  const graph = useLab((s) => s.project?.graph);
  const request = useLab((s) => s.trace);
  const laptopIp = useLab((s) => s.laptopIp);
  const result = useTraceResult();
  const active = useActiveEnvironment();
  const [initial] = useState(() => formFromRequest(request));
  const [choice, setChoice] = useState<SourceChoice>(initial.choice);
  const [target, setTarget] = useState(initial.target);
  // A request set from outside the form (matrix, audit, edge inspector) replaces what is typed.
  const [seen, setSeen] = useState(request);
  if (seen !== request) {
    setSeen(request);
    if (request) {
      const next = formFromRequest(request);
      setChoice(next.choice);
      setTarget(next.target);
    }
  }
  useEffect(() => {
    const ip = formFromRequest(request).laptopIp;
    if (ip !== null && ip !== labStore.getState().laptopIp) labStore.getState().setLaptopIp(ip);
  }, [request]);
  const failingRef = useRef<HTMLLIElement>(null);
  const failingHop = result?.hops.find((hop) => hop.status === 'fail');
  useEffect(() => {
    failingRef.current?.scrollIntoView({ block: 'center' });
  }, [result]);
  if (!graph) return null;

  const source = sourceFor(choice, laptopIp);
  const suggestions = suggestTargets(graph, source);
  const run = (nextTarget: string = target): void => {
    labStore.getState().setTrace({ source, target: nextTarget });
  };

  return (
    <div className="flex h-full min-h-0">
      <form
        className="w-80 shrink-0 space-y-2.5 overflow-y-auto border-r border-white/10 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          run();
        }}
      >
        <p className="flex items-center gap-1.5 text-xs font-medium text-white/55">
          Trace a request
          <HelpTip topic="trace" />
        </p>
        <label className="block space-y-1">
          <span className="text-xs text-white/55">Source</span>
          <select
            aria-label="Source"
            className={inputClass}
            value={choice}
            onChange={(event) => {
              const { value } = event.target;
              if (value === 'internet' || value === 'laptop') setChoice(value);
              else {
                const node = graph.nodes.find((n) => `service:${n.id}` === value);
                if (node) setChoice(`service:${node.id}`);
                const host = graph.hosts.find((h) => `host:${h.id}` === value);
                if (host) setChoice(`host:${host.id}`);
              }
            }}
          >
            <option value="internet">Internet</option>
            <option value="laptop">My laptop</option>
            {graph.hosts
              .filter((h) => h.kind === 'server' || `host:${h.id}` === choice)
              .map((host) => (
                <option key={host.id} value={`host:${host.id}`}>
                  Shell on {host.name}
                </option>
              ))}
            {graph.nodes
              .filter((n) => n.environmentId === active?.id || `service:${n.id}` === choice)
              .map((node) => (
                <option
                  key={node.id}
                  value={`service:${node.id}`}
                  disabled={node.placement === null}
                >
                  {nodeLabel(graph, node)}
                  {node.placement === null ? ' (not deployed)' : ''}
                </option>
              ))}
          </select>
        </label>
        {choice === 'laptop' && (
          <label className="block space-y-1">
            <span className="text-xs text-white/55">Laptop IP</span>
            <input
              aria-label="Laptop IP"
              className={`${inputClass} font-mono text-xs`}
              value={laptopIp}
              spellCheck={false}
              onChange={(event) => {
                labStore.getState().setLaptopIp(event.target.value);
              }}
            />
          </label>
        )}
        <label className="block space-y-1">
          <span className="text-xs text-white/55">Target</span>
          <input
            aria-label="Target"
            list="trace-targets"
            className={`${inputClass} font-mono text-xs`}
            value={target}
            placeholder="https://api.example.com"
            spellCheck={false}
            onChange={(event) => {
              setTarget(event.target.value);
            }}
          />
          <datalist id="trace-targets">
            {suggestions.map((suggestion) => (
              <option key={suggestion.target} value={suggestion.target}>
                {suggestion.label}
              </option>
            ))}
          </datalist>
        </label>
        {result?.outcome.kind === 'invalid' && (
          <p className="text-xs text-red-400">{result.outcome.reason}</p>
        )}
        <div className="flex flex-wrap gap-1">
          {suggestions.slice(0, MAX_CHIPS).map((suggestion) => (
            <button
              key={suggestion.target}
              type="button"
              title={suggestion.target}
              className="max-w-full truncate rounded-full border border-white/10 px-2 py-0.5 text-[11px] text-white/65 hover:bg-white/5"
              onClick={() => {
                setTarget(suggestion.target);
                run(suggestion.target);
              }}
            >
              {suggestion.label}
            </button>
          ))}
        </div>
        <button
          type="submit"
          disabled={target.trim() === ''}
          className="rounded-md bg-violet-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-violet-500 disabled:opacity-40"
        >
          Trace
        </button>
      </form>
      <div className="min-w-0 flex-1 overflow-y-auto">
        {result === null || result.outcome.kind === 'invalid' ? (
          <p className="p-4 text-sm text-white/50">
            Pick a source and a target to follow a request hop by hop.
          </p>
        ) : (
          <>
            <div className="sticky top-0 z-10 bg-[#11111a]">
              {result.outcome.kind === 'reached' ? (
                <div className="border-b border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-sm font-medium text-emerald-300">
                  Reached {reachedName(graph, result.outcome)}
                </div>
              ) : (
                <div className="border-b border-red-500/30 bg-red-500/10 px-4 py-2">
                  <p className="text-sm font-medium text-red-300">Blocked</p>
                  <p className="mt-1 text-[11px] text-white/45">What the client sees</p>
                  <pre className="mt-0.5 whitespace-pre-wrap font-mono text-xs text-red-200">
                    {result.outcome.symptom}
                  </pre>
                  {failingHop && (
                    <div className="mt-2 rounded-md border border-red-500/30 bg-[#11111a]/60">
                      <p className="px-4 pt-2 text-[11px] font-semibold uppercase tracking-wide text-red-300/80">
                        Failed at
                      </p>
                      <ul>
                        <Hop hop={failingHop} />
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
            <ul className="divide-y divide-white/5">
              {result.hops.map((hop, index) => (
                <Hop
                  key={`${hop.layer}:${String(index)}`}
                  hop={hop}
                  highlight={hop === failingHop}
                  liRef={hop === failingHop ? failingRef : undefined}
                />
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
