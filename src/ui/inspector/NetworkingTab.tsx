import { Plus, Trash2 } from 'lucide-react';
import {
  nodeLabel,
  type InfraNode,
  type ListenAddress,
  type LoadBalancingPolicy,
  type ProxyHealthChecks,
  type PortProtocol,
  type ProxyNode,
} from '../../engine';
import { labStore, useLab, browserRandom } from '../../store';
import { Field, NumberInput, Select, CommitInput } from '../fields';
import { HelpTip } from '../HelpTip';
import { groupRoutes } from './routeGroups';

const ADDRESSES: readonly { value: ListenAddress; label: string }[] = [
  { value: '0.0.0.0', label: '0.0.0.0 (all interfaces)' },
  { value: '127.0.0.1', label: '127.0.0.1 (localhost only)' },
  { value: '::', label: ':: (IPv6)' },
];

const PROTOCOLS: readonly { value: PortProtocol; label: string }[] = [
  { value: 'http', label: 'http' },
  { value: 'tcp', label: 'tcp' },
];

const POLICIES: readonly { value: LoadBalancingPolicy; label: string }[] = [
  { value: 'round-robin', label: 'Round-robin' },
  { value: 'least-connections', label: 'Least connections' },
  { value: 'ip-hash', label: 'IP hash' },
];

const HEALTH_CHECKS: readonly { value: ProxyHealthChecks; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'passive', label: 'Passive' },
  { value: 'active', label: 'Active' },
];

function nextFreePort(node: InfraNode): number {
  const used = new Set(node.listen.map((l) => l.port));
  let port = 8080;
  while (used.has(port)) port += 1;
  return port;
}

function ListenEditor({ node }: { node: InfraNode }) {
  const edit = (index: number, change: (draft: InfraNode['listen'][number]) => void): void => {
    labStore.getState().updateNode(node.id, (draft) => {
      const target = draft.listen[index];
      if (target) change(target);
    });
  };
  return (
    <div className="space-y-2">
      <ul className="space-y-2">
        {node.listen.map((listen, index) => (
          <li
            // Listen entries have no id, so the position is their identity.
            key={index}
            className="space-y-2 rounded-lg border border-white/10 bg-white/[0.02] p-3"
          >
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1 space-y-1">
                <Field label="Address" help="listenAddress">
                  <Select
                    label="Listen address"
                    value={listen.address}
                    options={ADDRESSES}
                    onChange={(address) => {
                      edit(index, (l) => {
                        l.address = address;
                      });
                    }}
                  />
                </Field>
              </div>
              <button
                type="button"
                title="Remove port"
                aria-label="Remove port"
                className="mt-6 text-white/35 hover:text-red-400"
                onClick={() => {
                  labStore.getState().updateNode(node.id, (draft) => {
                    draft.listen.splice(index, 1);
                  });
                }}
              >
                <Trash2 className="size-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Port" help="port">
                <NumberInput
                  label="Port"
                  value={listen.port}
                  min={1}
                  max={65535}
                  onCommit={(port) => {
                    edit(index, (l) => {
                      l.port = port;
                    });
                  }}
                />
              </Field>
              <Field label="Protocol">
                <Select
                  label="Protocol"
                  value={listen.protocol}
                  options={PROTOCOLS}
                  onChange={(protocol) => {
                    edit(index, (l) => {
                      l.protocol = protocol;
                    });
                  }}
                />
              </Field>
            </div>
          </li>
        ))}
      </ul>
      {node.listen.length === 0 && (
        <p className="text-xs text-white/45">
          This service listens on no port, so nothing can connect to it.
        </p>
      )}
      <button
        type="button"
        className="flex w-full items-center justify-center gap-2 rounded-md border border-white/10 px-3 py-2 text-sm text-white/80 hover:bg-white/5"
        onClick={() => {
          labStore.getState().updateNode(node.id, (draft) => {
            draft.listen.push({ address: '0.0.0.0', port: nextFreePort(draft), protocol: 'http' });
          });
        }}
      >
        <Plus className="size-4" />
        Add port
      </button>
    </div>
  );
}

type RoutesFlavor = 'route' | 'tunnel' | 'ingress';

function RoutesEditor({ node, flavor }: { node: ProxyNode; flavor: RoutesFlavor }) {
  const tunnel = flavor === 'tunnel';
  const k8s = flavor === 'ingress';
  const graph = useLab((s) => s.project?.graph);
  const nodes = graph?.nodes;
  // Routes may already point into another environment; keep those targets selectable so they stay visible.
  const targets = (nodes ?? []).filter(
    (n) =>
      n.id !== node.id &&
      (n.environmentId === node.environmentId || node.routes.some((r) => r.targetId === n.id)) &&
      (!k8s ||
        node.routes.some((r) => r.targetId === n.id) ||
        (n.kind === 'app' && n.placement?.hostId === node.placement?.hostId)),
  );

  const editRoute = (
    routeId: string,
    change: (draft: ProxyNode['routes'][number]) => void,
  ): void => {
    labStore.getState().updateNode(node.id, (draft) => {
      if (draft.kind !== 'proxy') return;
      const route = draft.routes.find((r) => r.id === routeId);
      if (route) change(route);
    });
  };

  const renderRoute = (route: ProxyNode['routes'][number]) => {
    const target = targets.find((t) => t.id === route.targetId);
    const options = targets.map((t) => ({
      value: t.id,
      label: graph ? nodeLabel(graph, t) : t.name,
    }));
    return (
      <li
        key={route.id}
        className="space-y-2 rounded-lg border border-white/10 bg-white/[0.02] p-3"
      >
        <div className="flex items-start gap-2">
          <div className="grid min-w-0 flex-1 grid-cols-2 gap-3">
            <Field label={tunnel ? 'Hostname' : 'Host'}>
              <CommitInput
                label={tunnel ? 'Ingress hostname' : 'Route host'}
                mono
                value={route.host}
                placeholder="any host"
                onCommit={(host) => {
                  editRoute(route.id, (r) => {
                    r.host = host.trim();
                  });
                  return null;
                }}
              />
            </Field>
            <Field label={k8s ? 'Path' : 'Path prefix'}>
              <CommitInput
                label="Route path prefix"
                mono
                value={route.pathPrefix}
                onCommit={(prefix) => {
                  if (!prefix.startsWith('/')) return 'The prefix must start with /.';
                  editRoute(route.id, (r) => {
                    r.pathPrefix = prefix;
                  });
                  return null;
                }}
              />
            </Field>
          </div>
          <button
            type="button"
            title="Remove route"
            aria-label="Remove route"
            className="mt-6 text-white/35 hover:text-red-400"
            onClick={() => {
              labStore.getState().updateNode(node.id, (draft) => {
                if (draft.kind === 'proxy')
                  draft.routes = draft.routes.filter((r) => r.id !== route.id);
              });
            }}
          >
            <Trash2 className="size-4" />
          </button>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label={tunnel || k8s ? 'Service' : 'Target'}>
            <Select
              label={tunnel ? 'Ingress service' : 'Route target'}
              value={target ? route.targetId : ''}
              options={target ? options : [{ value: '', label: 'Missing service' }, ...options]}
              onChange={(targetId) => {
                const next = targets.find((t) => t.id === targetId);
                editRoute(route.id, (r) => {
                  r.targetId = targetId;
                  r.targetPort = next?.listen[0]?.port ?? r.targetPort;
                });
              }}
            />
          </Field>
          <Field label={k8s ? 'Port' : tunnel ? 'Service port' : 'Target port'}>
            <NumberInput
              label={tunnel ? 'Ingress service port' : 'Route target port'}
              value={route.targetPort}
              min={1}
              max={65535}
              onCommit={(targetPort) => {
                editRoute(route.id, (r) => {
                  r.targetPort = targetPort;
                });
              }}
            />
          </Field>
        </div>
      </li>
    );
  };

  return (
    <div className="space-y-2">
      <ul className="space-y-2">
        {groupRoutes(node.routes).map((group) =>
          group.length > 1 ? (
            <li
              key={group.map((r) => r.id).join(':')}
              className="space-y-2 rounded-xl border border-violet-500/30 bg-violet-500/5 p-2"
            >
              <p className="flex items-center gap-1.5 px-1 text-xs font-medium text-violet-200">
                Pool · {String(group.length)} upstreams
                <HelpTip topic="loadBalancing" />
              </p>
              <ul className="space-y-2">{group.map(renderRoute)}</ul>
            </li>
          ) : (
            group.map(renderRoute)
          ),
        )}
      </ul>
      <button
        type="button"
        disabled={targets.length === 0}
        className="flex w-full items-center justify-center gap-2 rounded-md border border-white/10 px-3 py-2 text-sm text-white/80 hover:bg-white/5 disabled:opacity-40"
        onClick={() => {
          const first = targets[0];
          if (!first) return;
          labStore.getState().updateNode(node.id, (draft) => {
            if (draft.kind !== 'proxy') return;
            const hosts = new Set(draft.routes.map((r) => r.host).filter((h) => h !== ''));
            draft.routes.push({
              id: browserRandom.id(),
              host: hosts.size === 1 ? ([...hosts][0] ?? '') : '',
              pathPrefix: '/',
              targetId: first.id,
              targetPort: first.listen[0]?.port ?? 80,
            });
          });
        }}
      >
        <Plus className="size-4" />
        {tunnel ? 'Add ingress rule' : k8s ? 'Add rule' : 'Add route'}
      </button>
    </div>
  );
}

function LoadBalancingEditor({ node }: { node: ProxyNode }) {
  const edit = (recipe: (draft: ProxyNode) => void): void => {
    labStore.getState().updateNode(node.id, (draft) => {
      if (draft.kind === 'proxy') recipe(draft);
    });
  };
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label="Policy" help="loadBalancing">
        <Select
          label="Policy"
          value={node.loadBalancing.policy}
          options={POLICIES}
          onChange={(policy) => {
            edit((draft) => {
              draft.loadBalancing.policy = policy;
            });
          }}
        />
      </Field>
      <Field label="Health checks" help="healthChecks">
        <Select
          label="Health checks"
          value={node.loadBalancing.healthChecks}
          options={HEALTH_CHECKS}
          onChange={(healthChecks) => {
            edit((draft) => {
              draft.loadBalancing.healthChecks = healthChecks;
            });
          }}
        />
      </Field>
    </div>
  );
}

export function NetworkingTab({ node }: { node: InfraNode }) {
  const tunnel = node.kind === 'proxy' && node.engine === 'cloudflared';
  const k8sIngress = node.kind === 'proxy' && node.engine === 'ingress';
  const flavor: RoutesFlavor = tunnel ? 'tunnel' : k8sIngress ? 'ingress' : 'route';
  return (
    <div className="space-y-5">
      {k8sIngress ? null : tunnel ? (
        <p className="rounded-md border border-orange-400/30 bg-orange-400/10 p-2 text-xs text-orange-200">
          cloudflared connects outward to Cloudflare and listens on no port, so it needs no
          published port and no inbound firewall rule.
        </p>
      ) : (
        <ListenEditor node={node} />
      )}
      {node.kind === 'proxy' && (
        <div className="space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-white/50">
            {tunnel || k8sIngress ? 'Ingress rules' : 'Routes'}
            {tunnel && <HelpTip topic="cloudflareTunnel" />}
          </div>
          <RoutesEditor node={node} flavor={flavor} />
        </div>
      )}
      {node.kind === 'proxy' && !tunnel && !k8sIngress && (
        <div className="space-y-2">
          <div className="text-xs font-semibold uppercase tracking-wide text-white/50">
            Load balancing
          </div>
          <LoadBalancingEditor node={node} />
        </div>
      )}
    </div>
  );
}
