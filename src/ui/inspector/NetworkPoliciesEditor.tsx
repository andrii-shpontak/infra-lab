import { Plus, ShieldOff, Trash2 } from 'lucide-react';
import {
  clusterOf,
  createNetworkPolicy,
  createNetworkPolicyRule,
  isDefaultDeny,
  nodesIn,
  type InfraGraph,
  type NetworkPolicy,
  type NetworkPolicyRule,
} from '../../engine';
import { browserRandom, labStore, useLab } from '../../store';
import { CommitInput, Field, Select, Toggle } from '../fields';
import { HelpTip } from '../HelpTip';
import { formatPortList, parsePortList } from './k8sLogic';

const ALL = '';

const card = 'space-y-2 rounded-lg border border-white/10 bg-white/[0.02] p-3';
const addButton =
  'flex items-center justify-center gap-2 rounded-md border border-white/10 px-3 py-1.5 text-sm text-white/80 hover:bg-white/5 disabled:opacity-40';

function editPolicy(id: string, recipe: (policy: NetworkPolicy) => void): void {
  labStore.getState().updateNetworkPolicies((policies) => {
    const target = policies.find((policy) => policy.id === id);
    if (target) recipe(target);
  });
}

function RuleEditor({
  policy,
  rule,
  services,
}: {
  policy: NetworkPolicy;
  rule: NetworkPolicyRule;
  services: readonly string[];
}) {
  const edit = (recipe: (draft: NetworkPolicyRule) => void): void => {
    editPolicy(policy.id, (p) => {
      const target = p.ingress.find((r) => r.id === rule.id);
      if (target) recipe(target);
    });
  };
  const sources = services.filter((name) => name !== policy.serviceName);
  return (
    <li className="space-y-2 rounded-md border border-white/10 bg-black/20 p-2.5">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <Field label="From services">
            <ul className="space-y-1">
              {sources.map((name) => (
                <li key={name}>
                  <Toggle
                    label={name}
                    checked={rule.fromServices.includes(name)}
                    onChange={(on) => {
                      edit((draft) => {
                        draft.fromServices = on
                          ? [...draft.fromServices, name]
                          : draft.fromServices.filter((from) => from !== name);
                      });
                    }}
                  />
                </li>
              ))}
              {sources.length === 0 && (
                <li className="text-xs text-white/45">No other services.</li>
              )}
            </ul>
            {rule.fromServices.length === 0 && !rule.fromIngress && (
              <p className="text-xs text-amber-300">
                No source selected: every pod in the namespace is allowed.
              </p>
            )}
          </Field>
        </div>
        <button
          type="button"
          title="Remove rule"
          aria-label="Remove rule"
          className="text-white/35 hover:text-red-400"
          onClick={() => {
            editPolicy(policy.id, (p) => {
              p.ingress = p.ingress.filter((r) => r.id !== rule.id);
            });
          }}
        >
          <Trash2 className="size-4" />
        </button>
      </div>
      <Toggle
        label="From ingress controller"
        checked={rule.fromIngress}
        onChange={(on) => {
          edit((draft) => {
            draft.fromIngress = on;
          });
        }}
      />
      <Field label="Ports">
        <CommitInput
          label="Ports"
          mono
          value={formatPortList(rule.ports)}
          placeholder="All ports"
          onCommit={(raw) => {
            const ports = parsePortList(raw);
            if (ports === null) return 'Use a comma list of ports between 1 and 65535.';
            edit((draft) => {
              draft.ports = ports;
            });
            return null;
          }}
        />
      </Field>
    </li>
  );
}

function PolicyEditor({
  policy,
  services,
}: {
  policy: NetworkPolicy;
  services: readonly string[];
}) {
  const targets =
    policy.serviceName !== null && !services.includes(policy.serviceName)
      ? [...services, policy.serviceName]
      : services;
  return (
    <li className={card}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <Field label="Applies to">
            <Select
              label="Applies to"
              value={policy.serviceName ?? ALL}
              options={[
                { value: ALL, label: 'All services' },
                ...targets.map((name) => ({ value: name, label: name })),
              ]}
              onChange={(name) => {
                editPolicy(policy.id, (p) => {
                  p.serviceName = name === ALL ? null : name;
                });
              }}
            />
          </Field>
        </div>
        <button
          type="button"
          title="Remove policy"
          aria-label="Remove policy"
          className="mt-6 text-white/35 hover:text-red-400"
          onClick={() => {
            labStore.getState().updateNetworkPolicies((policies) => {
              const index = policies.findIndex((p) => p.id === policy.id);
              if (index !== -1) policies.splice(index, 1);
            });
          }}
        >
          <Trash2 className="size-4" />
        </button>
      </div>
      {policy.ingress.length === 0 ? (
        <p className="text-xs text-white/55">
          {isDefaultDeny(policy)
            ? 'Default deny: no pod accepts traffic until another policy allows it.'
            : 'No rules: the selected pods accept no traffic.'}
        </p>
      ) : (
        <ul className="space-y-2">
          {policy.ingress.map((rule) => (
            <RuleEditor key={rule.id} policy={policy} rule={rule} services={services} />
          ))}
        </ul>
      )}
      <button
        type="button"
        className={`${addButton} w-full`}
        onClick={() => {
          editPolicy(policy.id, (p) => {
            p.ingress.push(createNetworkPolicyRule(browserRandom));
          });
        }}
      >
        <Plus className="size-4" />
        Add rule
      </button>
    </li>
  );
}

function flannelClusters(graph: InfraGraph, environmentId: string): string[] {
  const names = new Set<string>();
  for (const node of nodesIn(graph, environmentId)) {
    const cluster = clusterOf(graph, node);
    if (cluster?.kubernetes.cni === 'flannel') names.add(cluster.name);
  }
  return [...names];
}

/** Policies of one namespace, which is one environment. */
export function NetworkPoliciesEditor({ environmentId }: { environmentId: string }) {
  const graph = useLab((s) => s.project?.graph);
  if (!graph) return null;
  const services = nodesIn(graph, environmentId).map((node) => node.name);
  const policies = graph.networkPolicies.filter((policy) => policy.environmentId === environmentId);
  const ignoredOn = flannelClusters(graph, environmentId);
  const add = (serviceName: string | null): void => {
    labStore.getState().updateNetworkPolicies((all) => {
      all.push(createNetworkPolicy(environmentId, serviceName, browserRandom));
    });
  };

  return (
    <section className="space-y-3">
      <div className="flex items-center gap-1.5 text-white/50">
        <h3 className="text-xs font-semibold uppercase tracking-wide">Network policies</h3>
        <HelpTip topic="k8sNetworkPolicy" />
      </div>
      {ignoredOn.length > 0 && policies.length > 0 && (
        <p className="text-xs text-amber-300">
          {ignoredOn.join(', ')} uses flannel, which ignores NetworkPolicy: these policies do
          nothing until the CNI is changed.
        </p>
      )}
      {policies.length === 0 && (
        <p className="text-xs text-white/45">
          No policies: every pod in this namespace accepts traffic from every other pod.
        </p>
      )}
      <ul className="space-y-2">
        {policies.map((policy) => (
          <PolicyEditor key={policy.id} policy={policy} services={services} />
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={addButton}
          onClick={() => {
            add(null);
          }}
        >
          <ShieldOff className="size-4" />
          Default deny
        </button>
        <button
          type="button"
          className={addButton}
          onClick={() => {
            add(services[0] ?? null);
          }}
        >
          <Plus className="size-4" />
          Add policy
        </button>
      </div>
    </section>
  );
}
