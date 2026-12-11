import { Plus, Trash2 } from 'lucide-react';
import {
  createAlbListener,
  fqdnOf,
  validateHostName,
  type AlbListener,
  type Host,
  type InfraGraph,
} from '../../engine';
import { browserRandom, labStore, useLab } from '../../store';
import { CommitInput, CopyableValue, Field, NumberInput, Select, Toggle } from '../fields';
import { HelpTip } from '../HelpTip';
import { nextListenerPort, removeInterfaceProblem, subnetIsPublic } from './cloudLogic';
import { FirewallPane, addButton, rowCard, sectionTitle, updateHost } from './HostInspector';
import { InspectorShell } from './InspectorShell';

const PROTOCOLS: readonly { value: AlbListener['protocol']; label: string }[] = [
  { value: 'http', label: 'HTTP' },
  { value: 'https', label: 'HTTPS' },
];

const deleteButton =
  'flex w-full items-center justify-center gap-2 rounded-md border border-red-500/30 px-3 py-2 text-sm text-red-300 hover:bg-red-500/10';

function SubnetsSection({ host, graph }: { host: Host; graph: InfraGraph }) {
  const networkId =
    host.interfaces[0]?.networkId ??
    graph.networks.find((n) => n.provider === 'aws' && n.subnets.length > 0)?.id;
  const network = graph.networks.find((n) => n.id === networkId);
  if (!network) return null;
  const unused = network.subnets.filter(
    (subnet) => !host.interfaces.some((iface) => iface.subnetId === subnet.id),
  );
  return (
    <section className="space-y-2">
      <div className="flex items-center gap-1.5">
        <h3 className={sectionTitle}>Subnets</h3>
        <HelpTip topic="awsSubnets" />
      </div>
      <ul className="space-y-1.5">
        {host.interfaces.map((iface) => {
          const subnet = network.subnets.find((s) => s.id === iface.subnetId);
          return (
            <li key={`${iface.networkId}:${iface.subnetId ?? ''}`} className={rowCard}>
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-sm text-white">
                    {subnet?.name ?? 'unknown'}
                    <span
                      className={`ml-2 text-[11px] ${subnet && subnetIsPublic(subnet) ? 'text-emerald-300' : 'text-sky-300'}`}
                    >
                      {subnet && subnetIsPublic(subnet) ? 'public' : 'private'}
                    </span>
                  </p>
                  <p className="font-mono text-[11px] text-white/45">
                    {subnet?.availabilityZone} · {iface.ip}
                  </p>
                </div>
                <button
                  type="button"
                  title="Remove from this subnet"
                  aria-label="Remove from this subnet"
                  className="text-white/35 hover:text-red-400"
                  onClick={() => {
                    const problem = removeInterfaceProblem(host, network, iface.subnetId ?? '');
                    if (problem !== null) {
                      labStore.getState().showToast('error', problem);
                      return;
                    }
                    updateHost(host, (draft) => {
                      draft.interfaces = draft.interfaces.filter(
                        (i) => !(i.networkId === iface.networkId && i.subnetId === iface.subnetId),
                      );
                    });
                  }}
                >
                  <Trash2 className="size-4" />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {unused.length > 0 && (
        <Select
          label="Add a subnet"
          value=""
          options={[
            { value: '', label: 'Add a subnet…' },
            ...unused.map((subnet) => ({
              value: subnet.id,
              label: `${subnet.name} · ${subnet.availabilityZone} · ${subnetIsPublic(subnet) ? 'public' : 'private'}`,
            })),
          ]}
          onChange={(subnetId) => {
            if (subnetId !== '') {
              labStore.getState().attachHost(host.id, network.id, subnetId);
            }
          }}
        />
      )}
    </section>
  );
}

function SettingsPane({ host }: { host: Host }) {
  const graph = useLab((s) => s.project?.graph);
  if (!graph) return null;
  const alb = host.kind === 'load-balancer';
  const database = graph.nodes.find(
    (node) => node.kind === 'database' && node.placement?.hostId === host.id,
  );
  return (
    <div className="space-y-4">
      <Field label="Name">
        <CommitInput
          label="Server name"
          mono
          value={host.name}
          onCommit={(name) => {
            const error = validateHostName(name, graph, host.id);
            if (error !== null) return error;
            labStore.getState().renameHost(host.id, name);
            return null;
          }}
        />
        <p className="text-xs text-white/45">
          The name is what other security groups refer to: sg:{host.name}.
        </p>
      </Field>
      <Field label={alb ? 'DNS name' : 'Endpoint'} help={alb ? 'awsAlb' : 'awsRds'}>
        <CopyableValue value={host.endpoint ?? ''} label={alb ? 'DNS name' : 'endpoint'} />
        <p className="text-xs text-white/45">
          {alb
            ? 'Point a CNAME record at this name.'
            : 'Resolves to a private address inside the VPC; apps connect to this name, not to an IP.'}
        </p>
      </Field>
      <Field label="Region">
        <div className="rounded-md border border-white/10 bg-white/5 px-2.5 py-1.5 text-sm text-white/60">
          {host.region}
        </div>
      </Field>
      {!alb && (
        <>
          <Field label="Engine">
            {database?.kind === 'database' ? (
              <button
                type="button"
                className="font-mono text-sm text-violet-300 hover:underline"
                onClick={() => {
                  labStore.getState().select({ type: 'service', id: database.id });
                }}
              >
                {database.engine} {database.version} ({database.name})
              </button>
            ) : (
              <p className="text-xs text-white/45">
                No database runs here yet. Place a database service on this RDS instance.
              </p>
            )}
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="CPU (vCPU)">
              <NumberInput
                label="Instance CPU"
                value={host.size.cpu}
                min={1}
                max={128}
                onCommit={(cpu) => {
                  updateHost(host, (draft) => {
                    draft.size.cpu = cpu;
                  });
                }}
              />
            </Field>
            <Field label="Memory (MB)">
              <NumberInput
                label="Instance memory"
                value={host.size.memoryMb}
                min={256}
                max={1048576}
                onCommit={(memoryMb) => {
                  updateHost(host, (draft) => {
                    draft.size.memoryMb = memoryMb;
                  });
                }}
              />
            </Field>
          </div>
          <Field label="Access" help="awsRds">
            <Toggle
              label="Publicly accessible"
              checked={host.publiclyAccessible}
              onChange={(publiclyAccessible) => {
                updateHost(host, (draft) => {
                  draft.publiclyAccessible = publiclyAccessible;
                });
              }}
            />
            {host.publiclyAccessible ? (
              <p className="text-xs text-amber-300">
                The endpoint now resolves to a public address. It is still unreachable without
                public subnets and an open security group, but this is rarely what you want.
              </p>
            ) : (
              <p className="text-xs text-white/45">
                Off: the endpoint resolves only inside the VPC.
              </p>
            )}
          </Field>
        </>
      )}
      <SubnetsSection host={host} graph={graph} />
      <button
        type="button"
        className={deleteButton}
        onClick={() => {
          labStore.getState().removeHost(host.id);
        }}
      >
        <Trash2 className="size-4" />
        {alb ? 'Delete load balancer' : 'Delete RDS instance'}
      </button>
    </div>
  );
}

function ListenerCard({ host, listener }: { host: Host; listener: AlbListener }) {
  const graph = useLab((s) => s.project?.graph);
  if (!graph) return null;
  const servers = graph.hosts.filter((candidate) => candidate.kind === 'server');
  const names = graph.dnsZones.flatMap((zone) =>
    zone.records.filter((record) => record.type !== 'TXT').map((record) => fqdnOf(zone, record)),
  );
  const edit = (change: (draft: AlbListener) => void): void => {
    updateHost(host, (draft) => {
      const target = draft.listeners.find((l) => l.id === listener.id);
      if (target) change(target);
    });
  };
  const https = listener.protocol === 'https';
  return (
    <li className={rowCard}>
      <div className="flex items-start gap-2">
        <div className="grid min-w-0 flex-1 grid-cols-2 gap-2">
          <Field label="Port">
            <CommitInput
              label="Listener port"
              mono
              value={String(listener.port)}
              onCommit={(raw) => {
                const port = Number(raw);
                if (!Number.isInteger(port) || port < 1 || port > 65535) {
                  return 'Use a port between 1 and 65535.';
                }
                if (host.listeners.some((l) => l.id !== listener.id && l.port === port)) {
                  return `${host.name} already has a listener on port ${String(port)}.`;
                }
                edit((l) => {
                  l.port = port;
                });
                return null;
              }}
            />
          </Field>
          <Field label="Protocol">
            <Select
              label="Listener protocol"
              value={listener.protocol}
              options={PROTOCOLS}
              onChange={(protocol) => {
                edit((l) => {
                  l.protocol = protocol;
                  if (protocol === 'https') l.redirectToHttps = false;
                });
              }}
            />
          </Field>
        </div>
        <button
          type="button"
          title="Remove listener"
          aria-label="Remove listener"
          className="mt-6 text-white/35 hover:text-red-400"
          onClick={() => {
            updateHost(host, (draft) => {
              draft.listeners = draft.listeners.filter((l) => l.id !== listener.id);
            });
          }}
        >
          <Trash2 className="size-4" />
        </button>
      </div>
      {https ? (
        <Field label="Certificate domain">
          <CommitInput
            label="Certificate domain"
            mono
            value={listener.certificateDomain ?? ''}
            placeholder="app.example.com"
            onCommit={(domain) => {
              const next = domain.trim().toLowerCase();
              edit((l) => {
                l.certificateDomain = next === '' ? null : next;
              });
              return null;
            }}
          />
          {names.length > 0 && (
            <Select
              label="Use a DNS name"
              value=""
              options={[
                { value: '', label: 'Use a DNS name…' },
                ...[...new Set(names)].map((name) => ({ value: name, label: name })),
              ]}
              onChange={(name) => {
                if (name !== '') {
                  edit((l) => {
                    l.certificateDomain = name;
                  });
                }
              }}
            />
          )}
          {listener.certificateDomain === null && (
            <p className="text-xs text-amber-300">
              Without an ACM certificate the TLS handshake fails for every name.
            </p>
          )}
        </Field>
      ) : (
        <Toggle
          label="Redirect to HTTPS"
          checked={listener.redirectToHttps}
          onChange={(redirectToHttps) => {
            edit((l) => {
              l.redirectToHttps = redirectToHttps;
            });
          }}
        />
      )}
      <Field label="Health check path">
        <CommitInput
          label="Health check path"
          mono
          value={listener.healthCheckPath}
          onCommit={(path) => {
            if (!path.startsWith('/')) return 'The path must start with /.';
            edit((l) => {
              l.healthCheckPath = path;
            });
            return null;
          }}
        />
      </Field>
      <div className="space-y-1.5">
        <p className="text-xs font-medium text-white/55">Targets</p>
        {listener.redirectToHttps && (
          <p className="text-xs text-white/45">
            This listener only redirects, so its targets are not used.
          </p>
        )}
        {listener.targets.map((target, index) => (
          <div key={`${target.hostId}:${String(index)}`} className="flex items-start gap-2">
            <div className="grid min-w-0 flex-1 grid-cols-[1fr_5rem] gap-2">
              <Select
                label="Target server"
                value={servers.some((s) => s.id === target.hostId) ? target.hostId : ''}
                options={[
                  ...(servers.some((s) => s.id === target.hostId)
                    ? []
                    : [{ value: '', label: 'Missing server' }]),
                  ...servers.map((s) => ({ value: s.id, label: s.name })),
                ]}
                onChange={(hostId) => {
                  edit((l) => {
                    const entry = l.targets[index];
                    if (entry && hostId !== '') entry.hostId = hostId;
                  });
                }}
              />
              <NumberInput
                label="Target port"
                value={target.port}
                min={1}
                max={65535}
                onCommit={(port) => {
                  edit((l) => {
                    const entry = l.targets[index];
                    if (entry) entry.port = port;
                  });
                }}
              />
            </div>
            <button
              type="button"
              title="Remove target"
              aria-label="Remove target"
              className="mt-2 text-white/35 hover:text-red-400"
              onClick={() => {
                edit((l) => {
                  l.targets.splice(index, 1);
                });
              }}
            >
              <Trash2 className="size-4" />
            </button>
          </div>
        ))}
        <button
          type="button"
          disabled={servers.length === 0}
          className={addButton}
          onClick={() => {
            const server = servers[0];
            if (!server) return;
            edit((l) => {
              l.targets.push({ hostId: server.id, port: 3000 });
            });
          }}
        >
          <Plus className="size-4" />
          Add target
        </button>
        {servers.length === 0 && (
          <p className="text-xs text-white/45">Add an AWS server to use as a target.</p>
        )}
      </div>
    </li>
  );
}

function ListenersPane({ host }: { host: Host }) {
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1.5">
        <h3 className={sectionTitle}>Listeners</h3>
        <HelpTip topic="awsAlb" />
      </div>
      <ul className="space-y-2">
        {host.listeners.map((listener) => (
          <ListenerCard key={listener.id} host={host} listener={listener} />
        ))}
      </ul>
      {host.listeners.length === 0 && (
        <p className="text-xs text-white/45">
          No listener: every connection to this load balancer is refused.
        </p>
      )}
      <button
        type="button"
        className={addButton}
        onClick={() => {
          const port = nextListenerPort(host.listeners);
          updateHost(host, (draft) => {
            draft.listeners.push({
              ...createAlbListener(browserRandom),
              port,
              protocol: port === 443 ? 'https' : 'http',
            });
          });
        }}
      >
        <Plus className="size-4" />
        Add listener
      </button>
    </div>
  );
}

export function ManagedHostInspector({ host }: { host: Host }) {
  const alb = host.kind === 'load-balancer';
  return (
    <InspectorShell
      resetKey={host.id}
      eyebrow={alb ? 'Application Load Balancer' : 'RDS database'}
      title={host.name}
      tabs={[
        { id: 'settings', label: 'Settings', content: <SettingsPane host={host} /> },
        ...(alb
          ? [{ id: 'listeners', label: 'Listeners', content: <ListenersPane host={host} /> }]
          : []),
        { id: 'firewall', label: 'Firewall', content: <FirewallPane host={host} /> },
      ]}
    />
  );
}
