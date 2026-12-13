import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  HOST_PROVIDERS,
  kubernetesAddresses,
  validateHostName,
  type Cluster,
  type Environment,
  type KubernetesCluster,
  type KubernetesNodePool,
} from '../../engine';
import { browserRandom, labStore, useActiveEnvironment, useLab } from '../../store';
import { CommitInput, CopyableValue, Field, NumberInput, Select, Toggle } from '../fields';
import {
  addButton,
  FirewallPane,
  rowCard,
  sectionTitle,
  ServicesPane,
  updateHost,
} from './HostInspector';
import { InspectorShell } from './InspectorShell';
import { CNI_INFO, INGRESS_CONTROLLERS, nextPoolName } from './k8sLogic';
import { NetworkPoliciesEditor } from './NetworkPoliciesEditor';

const POOL_NAME = /^[a-z0-9][a-z0-9-]*$/;

function updateCluster(host: Cluster, recipe: (draft: KubernetesCluster) => void): void {
  updateHost(host, (draft) => {
    if (draft.kubernetes) recipe(draft.kubernetes);
  });
}

function NodePools({ host }: { host: Cluster }) {
  const { nodePools } = host.kubernetes;
  const editPool = (id: string, recipe: (pool: KubernetesNodePool) => void): void => {
    updateCluster(host, (draft) => {
      const pool = draft.nodePools.find((candidate) => candidate.id === id);
      if (pool) recipe(pool);
    });
  };
  return (
    <section className="space-y-3">
      <h3 className={sectionTitle}>Node pools</h3>
      <ul className="space-y-2">
        {nodePools.map((pool) => (
          <li key={pool.id} className={rowCard}>
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <Field label="Name">
                  <CommitInput
                    label="Node pool name"
                    mono
                    value={pool.name}
                    onCommit={(name) => {
                      if (!POOL_NAME.test(name)) {
                        return 'Use lowercase letters, digits and hyphens.';
                      }
                      if (nodePools.some((other) => other.id !== pool.id && other.name === name)) {
                        return `There is already a pool named "${name}".`;
                      }
                      editPool(pool.id, (draft) => {
                        draft.name = name;
                      });
                      return null;
                    }}
                  />
                </Field>
              </div>
              <button
                type="button"
                title="Remove node pool"
                aria-label="Remove node pool"
                disabled={nodePools.length < 2}
                className="mt-6 text-white/35 hover:text-red-400 disabled:opacity-30 disabled:hover:text-white/35"
                onClick={() => {
                  updateCluster(host, (draft) => {
                    draft.nodePools = draft.nodePools.filter((other) => other.id !== pool.id);
                  });
                }}
              >
                <Trash2 className="size-4" />
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <Field label="Count">
                <NumberInput
                  label="Node count"
                  value={pool.count}
                  min={1}
                  max={50}
                  onCommit={(count) => {
                    editPool(pool.id, (draft) => {
                      draft.count = count;
                    });
                  }}
                />
              </Field>
              <Field label="CPU (vCPU)">
                <NumberInput
                  label="Node CPU"
                  value={pool.size.cpu}
                  min={1}
                  max={128}
                  onCommit={(cpu) => {
                    editPool(pool.id, (draft) => {
                      draft.size.cpu = cpu;
                    });
                  }}
                />
              </Field>
              <Field label="Memory (MB)">
                <NumberInput
                  label="Node memory"
                  value={pool.size.memoryMb}
                  min={512}
                  max={1048576}
                  onCommit={(memoryMb) => {
                    editPool(pool.id, (draft) => {
                      draft.size.memoryMb = memoryMb;
                    });
                  }}
                />
              </Field>
            </div>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className={addButton}
        onClick={() => {
          updateCluster(host, (draft) => {
            draft.nodePools.push({
              id: browserRandom.id(),
              name: nextPoolName(draft.nodePools.map((pool) => pool.name)),
              count: 1,
              size: { cpu: 2, memoryMb: 4096 },
            });
          });
        }}
      >
        <Plus className="size-4" />
        Add node pool
      </button>
    </section>
  );
}

function SettingsPane({ host }: { host: Cluster }) {
  const graph = useLab((s) => s.project?.graph);
  if (!graph) return null;
  const info = HOST_PROVIDERS[host.provider];
  const { kubernetes } = host;
  const nodes = kubernetesAddresses(graph).nodes.get(host.id) ?? [];
  const cni = CNI_INFO.find((entry) => entry.value === kubernetes.cni);
  return (
    <div className="space-y-4">
      <p className="text-xs text-white/45">
        Clusters are shared by all environments; each environment is a namespace.
      </p>
      <Field label="Name">
        <CommitInput
          label="Cluster name"
          mono
          value={host.name}
          onCommit={(name) => {
            const error = validateHostName(name, graph, host.id);
            if (error !== null) return error;
            labStore.getState().renameHost(host.id, name);
            return null;
          }}
        />
      </Field>
      <Field label="Distribution" help="composeToK8s">
        <div className="rounded-md border border-white/10 bg-white/5 px-2.5 py-1.5 text-sm text-white/60">
          {kubernetes.distribution.toUpperCase()} · {info.label}
        </div>
      </Field>
      <Field label="Region">
        <Select
          label="Region"
          value={host.region}
          options={info.regions.map((r) => ({ value: r.code, label: `${r.code} · ${r.label}` }))}
          onChange={(region) => {
            updateHost(host, (draft) => {
              draft.region = region;
            });
          }}
        />
      </Field>
      <Field label="Version">
        <CommitInput
          label="Kubernetes version"
          mono
          value={kubernetes.version}
          onCommit={(version) => {
            if (!/^\d+\.\d+$/.test(version.trim())) return 'Use a minor version such as 1.32.';
            updateCluster(host, (draft) => {
              draft.version = version.trim();
            });
            return null;
          }}
        />
      </Field>
      <Field label="CNI" help="k8sNetworkPolicy">
        <Select
          label="CNI"
          value={kubernetes.cni}
          options={CNI_INFO.map((entry) => ({ value: entry.value, label: entry.value }))}
          onChange={(value) => {
            updateCluster(host, (draft) => {
              draft.cni = value;
            });
          }}
        />
        {cni && (
          <p
            className={`text-xs ${kubernetes.cni === 'flannel' ? 'text-amber-300' : 'text-white/45'}`}
          >
            {kubernetes.cni === 'flannel' ? 'flannel: ignores NetworkPolicy. ' : ''}
            {cni.explanation}
          </p>
        )}
      </Field>
      <NodePools host={host} />
      <Field label="Ingress controller" help="k8sIngress">
        <Select
          label="Ingress controller"
          value={kubernetes.ingressController ?? ''}
          options={INGRESS_CONTROLLERS.map((entry) => ({
            value: entry.value ?? '',
            label: entry.label,
          }))}
          onChange={(value) => {
            updateCluster(host, (draft) => {
              draft.ingressController =
                value === 'ingress-nginx' || value === 'traefik' ? value : null;
            });
          }}
        />
        <p className="text-xs text-white/45">
          Installed as a LoadBalancer Service; an Ingress does nothing without it.
        </p>
      </Field>
      {host.publicIp !== null && (
        <Field label="Ingress address">
          <CopyableValue value={host.publicIp} label="ingress address" />
          <p className="text-xs text-white/45">
            {kubernetes.ingressController === null
              ? 'Nothing listens here until an ingress controller is installed.'
              : 'The controller LoadBalancer IP: point DNS records here.'}
          </p>
        </Field>
      )}
      <Field label="Metrics server" help="k8sHpa">
        <Toggle
          label="Metrics server"
          checked={kubernetes.metricsServer}
          onChange={(on) => {
            updateCluster(host, (draft) => {
              draft.metricsServer = on;
            });
          }}
        />
      </Field>
      <Field label="cert-manager">
        <Toggle
          label="cert-manager"
          checked={kubernetes.certManager}
          onChange={(on) => {
            updateCluster(host, (draft) => {
              draft.certManager = on;
            });
          }}
        />
        <p className="text-xs text-white/45">
          Turns an Ingress with automatic TLS into a Let's Encrypt certificate; without it the
          controller serves a self-signed one.
        </p>
      </Field>
      <p className="text-xs text-white/45">
        {nodes.length} node{nodes.length === 1 ? '' : 's'}:{' '}
        <span className="font-mono">{nodes.map((node) => node.name).join(', ')}</span>
      </p>
      <button
        type="button"
        className="flex w-full items-center justify-center gap-2 rounded-md border border-red-500/30 px-3 py-2 text-sm text-red-300 hover:bg-red-500/10"
        onClick={() => {
          labStore.getState().removeHost(host.id);
        }}
      >
        <Trash2 className="size-4" />
        Delete cluster
      </button>
    </div>
  );
}

function PoliciesPane() {
  const environments = useLab((s) => s.project?.graph.environments);
  const active = useActiveEnvironment();
  const [picked, setPicked] = useState<string | null>(null);
  if (!environments || !active) return null;
  const selected: Environment | undefined =
    environments.find((environment) => environment.id === picked) ?? active;
  return (
    <div className="space-y-4">
      <Field label="Namespace (environment)" help="k8sNamespaces">
        <Select
          label="Policy environment"
          value={selected.id}
          options={environments.map((environment) => ({
            value: environment.id,
            label: environment.name,
          }))}
          onChange={setPicked}
        />
      </Field>
      <NetworkPoliciesEditor environmentId={selected.id} />
    </div>
  );
}

export function ClusterInspector({ host }: { host: Cluster }) {
  return (
    <InspectorShell
      resetKey={host.id}
      eyebrow="Kubernetes cluster"
      title={host.name}
      tabs={[
        { id: 'settings', label: 'Settings', content: <SettingsPane host={host} /> },
        { id: 'policies', label: 'Policies', content: <PoliciesPane /> },
        { id: 'firewall', label: 'Firewall', content: <FirewallPane host={host} /> },
        { id: 'services', label: 'Services', content: <ServicesPane host={host} /> },
      ]}
    />
  );
}
