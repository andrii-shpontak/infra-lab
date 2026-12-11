import { Plus, Trash2 } from 'lucide-react';
import {
  NODE_PORT_MAX,
  NODE_PORT_MIN,
  containerAddresses,
  isCluster,
  kubernetesAddresses,
  publishAddressProblem,
  publishConflicts,
  type Host,
  type InfraGraph,
  type InfraNode,
  type PortPublish,
  type TransportProtocol,
} from '../../engine';
import { labStore, useLab } from '../../store';
import { CommitInput, CopyableValue, Field, NumberInput, Select } from '../fields';
import { SERVICE_TYPE_INFO } from './k8sLogic';
import { defaultPublish } from './portDefaults';
import { RuntimeSections } from './RuntimeSections';

function addressOptions(
  graph: InfraGraph,
  host: Host,
  current: string,
): { value: string; label: string }[] {
  const options = [
    { value: '0.0.0.0', label: '0.0.0.0 (all interfaces)' },
    { value: '127.0.0.1', label: '127.0.0.1 (this server only)' },
  ];
  if (host.publicIp !== null) {
    options.push({ value: host.publicIp, label: `${host.publicIp} · public` });
  }
  for (const iface of host.interfaces) {
    const network = graph.networks.find((n) => n.id === iface.networkId);
    options.push({
      value: iface.ip,
      label: `${iface.ip} · private (${network?.name ?? 'network'})`,
    });
  }
  if (!options.some((o) => o.value === current)) {
    options.push({ value: current, label: `${current} (not on this server)` });
  }
  return options;
}

const PROTOCOLS: readonly { value: TransportProtocol; label: string }[] = [
  { value: 'tcp', label: 'tcp' },
  { value: 'udp', label: 'udp' },
];

function editPlacement(
  node: InfraNode,
  recipe: (placement: NonNullable<InfraNode['placement']>) => void,
): void {
  labStore.getState().updateNode(node.id, (draft) => {
    if (draft.placement) recipe(draft.placement);
  });
}

function ServiceSettings({ node, host }: { node: InfraNode; host: Host }) {
  const graph = useLab((s) => s.project?.graph);
  const settings = node.placement?.kubernetes;
  if (!graph || !settings) return null;
  const addresses = kubernetesAddresses(graph);
  const info = SERVICE_TYPE_INFO.find((entry) => entry.value === settings.serviceType);
  const isIngress = node.kind === 'proxy' && node.engine === 'ingress';
  const clusterIp = addresses.clusterIps.get(node.id);
  const loadBalancer = addresses.loadBalancers.get(node.id);
  const assignedPort = addresses.nodePorts.get(node.id);
  if (isIngress) {
    return (
      <p className="text-xs text-white/45">
        An Ingress has no Service type: {host.name} serves it through its ingress controller.
      </p>
    );
  }
  return (
    <>
      <Field label="Service type" help="k8sService">
        <Select
          label="Service type"
          value={settings.serviceType}
          options={SERVICE_TYPE_INFO.map((entry) => ({ value: entry.value, label: entry.label }))}
          onChange={(serviceType) => {
            editPlacement(node, (p) => {
              if (!p.kubernetes) return;
              p.kubernetes.serviceType = serviceType;
              if (serviceType !== 'NodePort') p.kubernetes.nodePort = null;
            });
          }}
        />
        {info && <p className="text-xs text-white/45">{info.explanation}</p>}
      </Field>
      {settings.serviceType === 'NodePort' && (
        <Field label="NodePort">
          <CommitInput
            label="NodePort"
            mono
            value={settings.nodePort === null ? '' : String(settings.nodePort)}
            placeholder={
              assignedPort === undefined ? 'Automatic' : `Automatic (${String(assignedPort)})`
            }
            onCommit={(raw) => {
              const text = raw.trim();
              const port = text === '' ? null : Number(text);
              if (port !== null) {
                if (!Number.isInteger(port) || port < NODE_PORT_MIN || port > NODE_PORT_MAX) {
                  return `Use a whole number between ${String(NODE_PORT_MIN)} and ${String(NODE_PORT_MAX)}.`;
                }
                const taken = graph.nodes.some(
                  (other) =>
                    other.id !== node.id &&
                    other.placement?.hostId === host.id &&
                    other.placement.kubernetes?.nodePort === port,
                );
                if (taken) return `Port ${String(port)} is already used on ${host.name}.`;
              }
              editPlacement(node, (p) => {
                if (p.kubernetes) p.kubernetes.nodePort = port;
              });
              return null;
            }}
          />
        </Field>
      )}
      {clusterIp !== undefined && (
        <Field label="Cluster IP">
          <CopyableValue value={clusterIp} label="cluster IP" />
        </Field>
      )}
      {loadBalancer !== undefined && (
        <Field label="External IP">
          <CopyableValue value={loadBalancer} label="external IP" />
        </Field>
      )}
    </>
  );
}

export function DeployTab({ node }: { node: InfraNode }) {
  const graph = useLab((s) => s.project?.graph);
  if (!graph) return null;
  const { placement } = node;
  const host = graph.hosts.find((h) => h.id === placement?.hostId);
  const addresses = containerAddresses(graph).get(node.id) ?? [];
  const conflicts = publishConflicts(graph).filter((c) => c.nodeIds.includes(node.id));

  return (
    <div className="space-y-4">
      <Field label="Server">
        <Select
          label="Server"
          value={host?.id ?? ''}
          options={[
            { value: '', label: 'Not deployed' },
            ...graph.hosts
              .filter(
                (h) =>
                  h.id === host?.id ||
                  h.kind === 'server' ||
                  h.kind === 'kubernetes-cluster' ||
                  (h.kind === 'managed-database' &&
                    node.kind === 'database' &&
                    !graph.nodes.some((n) => n.placement?.hostId === h.id)),
              )
              .map((h) => ({ value: h.id, label: h.name })),
          ]}
          onChange={(hostId) => {
            if (hostId === '') labStore.getState().unplaceService(node.id);
            else labStore.getState().placeService(node.id, hostId);
          }}
        />
      </Field>
      {graph.hosts.length === 0 && (
        <p className="text-xs text-white/45">
          There are no servers yet. Add one in the Topology view.
        </p>
      )}
      {placement && host && isCluster(host) && <ServiceSettings node={node} host={host} />}
      {placement && host && !isCluster(host) && (
        <>
          <Field label="Docker networks" help="dockerNetwork">
            <ul className="space-y-1">
              {host.dockerNetworks.map((network) => {
                const checked = placement.dockerNetworkIds.includes(network.id);
                const ip = addresses.find((a) => a.dockerNetworkId === network.id)?.ip;
                return (
                  <li key={network.id}>
                    <label className="flex cursor-pointer items-center gap-2 text-sm text-white/80">
                      <input
                        type="checkbox"
                        className="size-4 accent-violet-500"
                        checked={checked}
                        onChange={(event) => {
                          editPlacement(node, (p) => {
                            p.dockerNetworkIds = event.target.checked
                              ? [...p.dockerNetworkIds, network.id]
                              : p.dockerNetworkIds.filter((id) => id !== network.id);
                          });
                        }}
                      />
                      <span className="font-mono">{network.name}</span>
                      {checked && ip && (
                        <span className="ml-auto font-mono text-xs text-white/45">{ip}</span>
                      )}
                    </label>
                  </li>
                );
              })}
            </ul>
          </Field>
          <Field label="Published ports" help="portPublish">
            <div className="space-y-2">
              {placement.publish.map((publish, index) => {
                const addressProblem = publishAddressProblem(host, publish);
                const listens = node.listen.some((l) => l.port === publish.containerPort);
                const edit = (change: (draft: PortPublish) => void): void => {
                  editPlacement(node, (p) => {
                    const target = p.publish[index];
                    if (target) change(target);
                  });
                };
                return (
                  <div
                    // Publications have no id, so the position is their identity.
                    key={index}
                    className="space-y-2 rounded-lg border border-white/10 bg-white/[0.02] p-3"
                  >
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <Field label="Host address" help="dockerUfw">
                          <Select
                            label="Host address"
                            value={publish.hostAddress}
                            options={addressOptions(graph, host, publish.hostAddress)}
                            onChange={(hostAddress) => {
                              edit((d) => {
                                d.hostAddress = hostAddress;
                              });
                            }}
                          />
                        </Field>
                      </div>
                      <button
                        type="button"
                        title="Remove publication"
                        aria-label="Remove publication"
                        className="mt-6 text-white/35 hover:text-red-400"
                        onClick={() => {
                          editPlacement(node, (p) => {
                            p.publish.splice(index, 1);
                          });
                        }}
                      >
                        <Trash2 className="size-4" />
                      </button>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <Field label="Host port">
                        <NumberInput
                          label="Host port"
                          value={publish.hostPort}
                          min={1}
                          max={65535}
                          onCommit={(hostPort) => {
                            edit((d) => {
                              d.hostPort = hostPort;
                            });
                          }}
                        />
                      </Field>
                      <Field label="Container port">
                        <NumberInput
                          label="Container port"
                          value={publish.containerPort}
                          min={1}
                          max={65535}
                          onCommit={(containerPort) => {
                            edit((d) => {
                              d.containerPort = containerPort;
                            });
                          }}
                        />
                      </Field>
                      <Field label="Protocol">
                        <Select
                          label="Publish protocol"
                          value={publish.protocol}
                          options={PROTOCOLS}
                          onChange={(protocol) => {
                            edit((d) => {
                              d.protocol = protocol;
                            });
                          }}
                        />
                      </Field>
                    </div>
                    {addressProblem && <p className="text-xs text-red-400">{addressProblem}</p>}
                    {!listens && (
                      <p className="text-xs text-amber-300">
                        {node.name} does not listen on port {publish.containerPort}
                        {node.listen.length > 0
                          ? ` (it listens on ${node.listen.map((l) => String(l.port)).join(', ')})`
                          : ''}
                        .
                      </p>
                    )}
                  </div>
                );
              })}
              {conflicts.map((conflict, index) => (
                <p key={`${String(index)}:${conflict.message}`} className="text-xs text-red-400">
                  {conflict.message}
                </p>
              ))}
              <button
                type="button"
                className="flex w-full items-center justify-center gap-2 rounded-md border border-white/10 px-3 py-2 text-sm text-white/80 hover:bg-white/5"
                onClick={() => {
                  const onHost = graph.nodes.flatMap((n) =>
                    n.placement?.hostId === host.id ? n.placement.publish : [],
                  );
                  const fresh = defaultPublish(
                    node.listen.map((l) => l.port),
                    placement.publish,
                    onHost,
                  );
                  editPlacement(node, (p) => {
                    p.publish.push(fresh);
                  });
                }}
              >
                <Plus className="size-4" />
                Publish a port
              </button>
            </div>
          </Field>
        </>
      )}
      <RuntimeSections node={node} />
    </div>
  );
}
