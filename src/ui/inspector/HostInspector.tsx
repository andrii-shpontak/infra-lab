import { Cloud, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  cloudflareFirewallRules,
  HOST_PROVIDERS,
  hostDisk,
  UPTIME_DAYS,
  cidrContains,
  cidrsOverlap,
  nextFreeIp,
  parseCidr,
  parseIpv4,
  validateHostName,
  validateInterfaceIp,
  type DiskCategory,
  type FirewallRule,
  type Host,
  type InfraGraph,
  type TransportProtocol,
} from '../../engine';
import { browserRandom, labStore, useLab } from '../../store';
import { CommitInput, Field, NumberInput, Select, Toggle } from '../fields';
import { InspectorShell } from './InspectorShell';
import {
  firewallRuleProblem,
  securityGroupSuggestions,
  sourceDisplay,
  subnetIsPublic,
} from './cloudLogic';
import { QUICK_RULES, defaultCustomRulePort, descriptionAfterPortsEdit } from './portDefaults';

const PUBLIC_RANGES = ['203.0.113.0/24', '198.51.100.0/24'];
const DOCKER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const PROTOCOLS: readonly { value: TransportProtocol; label: string }[] = [
  { value: 'tcp', label: 'tcp' },
  { value: 'udp', label: 'udp' },
];

export const sectionTitle = 'text-xs font-semibold uppercase tracking-wide text-white/50';
export const rowCard = 'space-y-2 rounded-lg border border-white/10 bg-white/[0.02] p-3';
export const addButton =
  'flex w-full items-center justify-center gap-2 rounded-md border border-white/10 px-3 py-2 text-sm text-white/80 hover:bg-white/5 disabled:opacity-40';

export function updateHost(host: Host, recipe: (draft: Host) => void): void {
  labStore.getState().updateHost(host.id, recipe);
}

function freePublicIp(hosts: readonly Host[]): string | null {
  const taken = hosts.flatMap((h) => (h.publicIp === null ? [] : [h.publicIp]));
  for (const range of PUBLIC_RANGES) {
    const ip = nextFreeIp(range, taken);
    if (ip !== null) return ip;
  }
  return null;
}

function setPublicIp(host: Host, graph: InfraGraph, on: boolean): void {
  const ip = on ? freePublicIp(graph.hosts) : null;
  if (on && ip === null) {
    labStore.getState().showToast('error', 'No free documentation addresses are left.');
    return;
  }
  updateHost(host, (draft) => {
    draft.publicIp = ip;
  });
}

const DISK_CATEGORY_COLOR: Record<DiskCategory, string> = {
  system: 'bg-slate-400',
  images: 'bg-sky-400',
  volumes: 'bg-violet-400',
  logs: 'bg-amber-400',
  backups: 'bg-emerald-400',
};

function DiskField({ host, graph }: { host: Host; graph: InfraGraph }) {
  const disk = hostDisk(graph, host);
  const shown = Math.min(100, disk.percent);
  return (
    <div className="space-y-2">
      <Field label="Disk (GB)">
        <NumberInput
          label="Server disk"
          value={host.diskGb}
          min={1}
          max={1048576}
          onCommit={(diskGb) => {
            updateHost(host, (draft) => {
              draft.diskGb = diskGb;
            });
          }}
        />
      </Field>
      <div
        role="img"
        aria-label={`Disk usage ${String(Math.round(shown))}%`}
        className="flex h-2 overflow-hidden rounded-full bg-white/10"
      >
        {disk.breakdown.map((item) => (
          <div
            key={item.label}
            title={`${item.label}: ${item.gb.toFixed(1)} GB`}
            className={DISK_CATEGORY_COLOR[item.category]}
            style={{ width: `${String((Math.min(item.gb, disk.sizeGb) / disk.sizeGb) * 100)}%` }}
          />
        ))}
      </div>
      <p
        className={`text-xs ${disk.full ? 'text-red-300' : disk.almostFull ? 'text-amber-300' : 'text-white/45'}`}
      >
        {Math.min(disk.usedGb, disk.sizeGb).toFixed(1)} of {disk.sizeGb} GB in use after{' '}
        {UPTIME_DAYS} days
        {disk.full ? ' (full)' : ''}
      </p>
    </div>
  );
}

function SettingsPane({ host }: { host: Host }) {
  const graph = useLab((s) => s.project?.graph);
  const info = HOST_PROVIDERS[host.provider];
  if (!graph) return null;
  return (
    <div className="space-y-4">
      <p className="text-xs text-white/45">Servers are shared by all environments.</p>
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
      </Field>
      <Field label="Provider">
        <div className="rounded-md border border-white/10 bg-white/5 px-2.5 py-1.5 text-sm text-white/60">
          {info.label} · {info.machineLabel}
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
      <div className="grid grid-cols-2 gap-3">
        <Field label="CPU (vCPU)">
          <NumberInput
            label="Server CPU"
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
            label="Server memory"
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
      {host.kind === 'server' && <DiskField host={host} graph={graph} />}
      <Field label="Public IP" help="publicIp">
        <Toggle
          label="Has a public IP"
          checked={host.publicIp !== null}
          onChange={(on) => {
            setPublicIp(host, graph, on);
          }}
        />
      </Field>
      {host.publicIp !== null && (
        <CommitInput
          label="Public IP address"
          mono
          value={host.publicIp}
          onCommit={(ip) => {
            if (parseIpv4(ip) === null) return `"${ip}" is not a valid IPv4 address.`;
            updateHost(host, (draft) => {
              draft.publicIp = ip;
            });
            return null;
          }}
        />
      )}
      <button
        type="button"
        className="flex w-full items-center justify-center gap-2 rounded-md border border-red-500/30 px-3 py-2 text-sm text-red-300 hover:bg-red-500/10"
        onClick={() => {
          labStore.getState().removeHost(host.id);
        }}
      >
        <Trash2 className="size-4" />
        Delete server
      </button>
    </div>
  );
}

function parsePorts(raw: string): { from: number; to: number } | null {
  const match = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(raw);
  if (!match) return null;
  const from = Number(match[1]);
  return { from, to: match[2] === undefined ? from : Number(match[2]) };
}

const portsText = (rule: FirewallRule): string =>
  rule.ports.from === rule.ports.to
    ? String(rule.ports.from)
    : `${String(rule.ports.from)}-${String(rule.ports.to)}`;

function CloudflarePreset({
  host,
  layer,
}: {
  host: Host;
  layer: 'cloudFirewall' | 'hostFirewall';
}) {
  const [open, setOpen] = useState(false);
  const [port, setPort] = useState('443');
  const parsed = parsePorts(port);
  const valid =
    parsed !== null && parsed.from === parsed.to && parsed.from >= 1 && parsed.from <= 65535;

  if (!open) {
    return (
      <button
        type="button"
        className="flex items-center gap-1 rounded-md border border-white/10 px-2 py-1 text-xs text-white/75 hover:bg-white/5"
        onClick={() => {
          setOpen(true);
        }}
      >
        <Cloud className="size-3" />
        Allow Cloudflare IPs…
      </button>
    );
  }
  return (
    <form
      className="flex w-full items-center gap-2 rounded-md border border-white/10 p-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid) return;
        const added = cloudflareFirewallRules(host[layer].inbound, parsed.from, () =>
          browserRandom.id(),
        );
        if (added.length > 0) {
          updateHost(host, (draft) => {
            draft[layer].inbound.push(...added);
          });
        }
        labStore
          .getState()
          .showToast(
            'info',
            added.length === 0
              ? `Port ${String(parsed.from)} already allows every Cloudflare range.`
              : `Added ${String(added.length)} Cloudflare rules for port ${String(parsed.from)}.`,
          );
        setOpen(false);
      }}
    >
      <label className="flex items-center gap-2 text-xs text-white/60">
        Port
        <input
          aria-label="Cloudflare port"
          className="w-20 rounded-md border border-white/10 bg-[#0b0b12] px-2 py-1 font-mono text-sm text-white outline-none focus:border-violet-500"
          value={port}
          onChange={(event) => {
            setPort(event.target.value);
          }}
        />
      </label>
      <button
        type="submit"
        disabled={!valid}
        className="rounded-md bg-violet-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-40"
      >
        Add 15 rules
      </button>
      <button
        type="button"
        className="rounded-md border border-white/10 px-2.5 py-1 text-xs text-white/70 hover:bg-white/5"
        onClick={() => {
          setOpen(false);
        }}
      >
        Cancel
      </button>
    </form>
  );
}

function FirewallSection({
  host,
  layer,
  title,
  toggleNote,
  help,
}: {
  host: Host;
  layer: 'cloudFirewall' | 'hostFirewall';
  title: string;
  /** Set when the on/off switch is locked, with the reason. */
  toggleNote: string | null;
  help: 'cloudFirewall' | 'hostFirewall';
}) {
  const firewall = host[layer];
  const graph = useLab((s) => s.project?.graph);
  const nodes = graph?.nodes;
  const groupSources =
    graph && layer === 'cloudFirewall' && host.provider === 'aws'
      ? securityGroupSuggestions(graph, host)
      : [];
  const editRule = (id: string, change: (rule: FirewallRule) => void): void => {
    updateHost(host, (draft) => {
      const rule = draft[layer].inbound.find((r) => r.id === id);
      if (rule) change(rule);
    });
  };
  const tryRule = (rule: FirewallRule, change: (rule: FirewallRule) => void): string | null => {
    const candidate = structuredClone(rule);
    change(candidate);
    const error = firewallRuleProblem(host, layer, candidate);
    if (error !== null) return error;
    editRule(rule.id, change);
    return null;
  };

  return (
    <section className="space-y-3">
      <div className="flex items-center gap-1.5">
        <h3 className={sectionTitle}>{title}</h3>
      </div>
      <Field label="Status" help={help}>
        <Toggle
          label="Enabled"
          checked={firewall.enabled}
          onChange={(enabled) => {
            if (toggleNote !== null) return;
            updateHost(host, (draft) => {
              draft[layer].enabled = enabled;
            });
          }}
        />
      </Field>
      {toggleNote !== null && <p className="text-xs text-white/45">{toggleNote}</p>}
      {!firewall.enabled && toggleNote === null && (
        <p className="text-xs text-white/45">Disabled: every inbound port is open at this layer.</p>
      )}
      <ul className="space-y-2">
        {firewall.inbound.map((rule) => (
          <li key={rule.id} className={rowCard}>
            <div className="flex items-start gap-2">
              <div className="grid min-w-0 flex-1 grid-cols-2 gap-2">
                <Field label="Ports">
                  <CommitInput
                    label="Rule ports"
                    mono
                    value={portsText(rule)}
                    onCommit={(raw) => {
                      const ports = parsePorts(raw);
                      if (!ports) return 'Use a port like 22 or a range like 8000-8100.';
                      return tryRule(rule, (r) => {
                        r.ports = ports;
                        r.description = descriptionAfterPortsEdit(r.description, ports);
                      });
                    }}
                  />
                </Field>
                <Field label="Protocol">
                  <Select
                    label="Rule protocol"
                    value={rule.protocol}
                    options={PROTOCOLS}
                    onChange={(protocol) => {
                      editRule(rule.id, (r) => {
                        r.protocol = protocol;
                      });
                    }}
                  />
                </Field>
              </div>
              <button
                type="button"
                title="Remove rule"
                aria-label="Remove rule"
                className="mt-6 text-white/35 hover:text-red-400"
                onClick={() => {
                  updateHost(host, (draft) => {
                    draft[layer].inbound = draft[layer].inbound.filter((r) => r.id !== rule.id);
                  });
                }}
              >
                <Trash2 className="size-4" />
              </button>
            </div>
            <Field
              label="Source"
              help={
                layer === 'cloudFirewall' && host.provider === 'aws'
                  ? 'awsSecurityGroups'
                  : undefined
              }
            >
              <CommitInput
                label="Rule source"
                mono
                value={rule.source}
                onCommit={(source) =>
                  tryRule(rule, (r) => {
                    r.source = source.trim();
                  })
                }
              />
              {sourceDisplay(rule.source) !== rule.source && (
                <p className="text-xs text-sky-300">
                  {sourceDisplay(rule.source)}: instances in that security group, over their private
                  addresses
                </p>
              )}
              {groupSources.length > 0 && (
                <Select
                  label="Use a security group"
                  value=""
                  options={[
                    { value: '', label: 'Use a security group…' },
                    ...groupSources.map((source) => ({
                      value: source,
                      label: sourceDisplay(source),
                    })),
                  ]}
                  onChange={(source) => {
                    if (source !== '') {
                      editRule(rule.id, (r) => {
                        r.source = source;
                      });
                    }
                  }}
                />
              )}
            </Field>
            <Field label="Description">
              <CommitInput
                label="Rule description"
                value={rule.description}
                onCommit={(description) => {
                  editRule(rule.id, (r) => {
                    r.description = description;
                  });
                  return null;
                }}
              />
            </Field>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-1.5">
        {QUICK_RULES.map((quick) => (
          <button
            key={quick.label}
            type="button"
            className="flex items-center gap-1 rounded-md border border-white/10 px-2 py-1 text-xs text-white/75 hover:bg-white/5"
            onClick={() => {
              updateHost(host, (draft) => {
                draft[layer].inbound.push({
                  id: browserRandom.id(),
                  ports: { from: quick.port, to: quick.port },
                  protocol: 'tcp',
                  source: '0.0.0.0/0',
                  description: quick.description,
                });
              });
            }}
          >
            <Plus className="size-3" />
            {quick.label}
          </button>
        ))}
        <button
          type="button"
          className="flex items-center gap-1 rounded-md border border-white/10 px-2 py-1 text-xs text-white/75 hover:bg-white/5"
          onClick={() => {
            const published = (nodes ?? []).flatMap((n) =>
              n.placement?.hostId === host.id ? n.placement.publish : [],
            );
            const { port, protocol } = defaultCustomRulePort(published, firewall.inbound);
            updateHost(host, (draft) => {
              draft[layer].inbound.push({
                id: browserRandom.id(),
                ports: { from: port, to: port },
                protocol,
                source: '0.0.0.0/0',
                description: '',
              });
            });
          }}
        >
          <Plus className="size-3" />
          Custom rule
        </button>
        <CloudflarePreset host={host} layer={layer} />
      </div>
    </section>
  );
}

export function FirewallPane({ host }: { host: Host }) {
  const info = HOST_PROVIDERS[host.provider];
  const machine =
    host.kind === 'load-balancer'
      ? 'Application Load Balancer'
      : host.kind === 'managed-database'
        ? 'RDS instance'
        : info.machineLabel;
  const cloudNote =
    info.cloudFirewall === 'always'
      ? `${info.cloudFirewallLabel ?? 'The cloud firewall'} is always attached to an ${machine} and can't be turned off.`
      : info.cloudFirewall === 'none'
        ? 'A home server has no provider firewall in front of it.'
        : null;
  return (
    <div className="space-y-6">
      <FirewallSection
        host={host}
        layer="cloudFirewall"
        title={info.cloudFirewallLabel ?? 'Cloud firewall'}
        toggleNote={cloudNote}
        help="cloudFirewall"
      />
      {host.kind === 'server' && (
        <FirewallSection
          host={host}
          layer="hostFirewall"
          title="Host firewall (ufw)"
          toggleNote={null}
          help="hostFirewall"
        />
      )}
    </div>
  );
}

function NetworksPane({ host }: { host: Host }) {
  const graph = useLab((s) => s.project?.graph);
  if (!graph) return null;
  const joinable = graph.networks.filter((n) => !host.interfaces.some((i) => i.networkId === n.id));

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <h3 className={sectionTitle}>Private networks</h3>
        <ul className="space-y-2">
          {host.interfaces.map((iface) => {
            const network = graph.networks.find((n) => n.id === iface.networkId);
            const subnet = network?.subnets.find((candidate) => candidate.id === iface.subnetId);
            return (
              <li key={`${iface.networkId}:${iface.subnetId ?? ''}`} className={rowCard}>
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-mono text-sm text-white">
                    {network?.name ?? 'unknown'}
                  </span>
                  <button
                    type="button"
                    title="Leave network"
                    aria-label="Leave network"
                    className="text-white/35 hover:text-red-400"
                    onClick={() => {
                      labStore.getState().detachHost(host.id, iface.networkId);
                    }}
                  >
                    <Trash2 className="size-4" />
                  </button>
                </div>
                {network && subnet && (
                  <Field label="Subnet" help="awsSubnets">
                    <Select
                      label="Subnet"
                      value={subnet.id}
                      options={network.subnets.map((candidate) => ({
                        value: candidate.id,
                        label: `${candidate.name} · ${candidate.cidr} · ${candidate.availabilityZone} · ${subnetIsPublic(candidate) ? 'public' : 'private'}`,
                      }))}
                      onChange={(subnetId) => {
                        labStore
                          .getState()
                          .setInterfaceSubnet(host.id, iface.networkId, iface.subnetId, subnetId);
                      }}
                    />
                  </Field>
                )}
                <Field label={`IP in ${subnet?.cidr ?? network?.cidr ?? ''}`}>
                  <CommitInput
                    label="Interface IP"
                    mono
                    value={iface.ip}
                    onCommit={(ip) => {
                      const error = validateInterfaceIp(graph, host.id, iface.networkId, ip);
                      if (error !== null) return error;
                      if (subnet && !cidrContains(subnet.cidr, ip)) {
                        return `${ip} is outside ${subnet.name} (${subnet.cidr}).`;
                      }
                      updateHost(host, (draft) => {
                        const target = draft.interfaces.find(
                          (i) => i.networkId === iface.networkId,
                        );
                        if (target) target.ip = ip;
                      });
                      return null;
                    }}
                  />
                </Field>
                {subnet && (
                  <>
                    <Toggle
                      label="Public IP"
                      checked={host.publicIp !== null}
                      onChange={(on) => {
                        setPublicIp(host, graph, on);
                      }}
                    />
                    {host.publicIp !== null && !subnetIsPublic(subnet) && (
                      <p className="text-xs text-amber-300">
                        {subnet.name} has no route to an internet gateway, so this public IP cannot
                        be reached.
                      </p>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
        {joinable.length > 0 && (
          <Select
            label="Join a network"
            value=""
            options={[
              { value: '', label: 'Join a network…' },
              ...joinable.map((n) => ({ value: n.id, label: `${n.name} · ${n.cidr}` })),
            ]}
            onChange={(networkId) => {
              if (networkId !== '') labStore.getState().attachHost(host.id, networkId);
            }}
          />
        )}
        {graph.networks.length === 0 && (
          <p className="text-xs text-white/45">
            Add a VPC or WireGuard network from the left panel.
          </p>
        )}
      </section>
      <section className="space-y-3">
        <div className="flex items-center gap-1.5 text-white/50">
          <h3 className={sectionTitle}>Docker networks</h3>
        </div>
        <ul className="space-y-2">
          {host.dockerNetworks.map((network) => (
            <li key={network.id} className={rowCard}>
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1 space-y-2">
                  <CommitInput
                    label="Docker network name"
                    mono
                    value={network.name}
                    onCommit={(name) => {
                      if (!DOCKER_NAME.test(name)) {
                        return 'Use letters, digits, underscores, dots and hyphens, starting with a letter or digit.';
                      }
                      if (host.dockerNetworks.some((n) => n.id !== network.id && n.name === name)) {
                        return `${host.name} already has a Docker network named "${name}".`;
                      }
                      updateHost(host, (draft) => {
                        const target = draft.dockerNetworks.find((n) => n.id === network.id);
                        if (target) target.name = name;
                      });
                      return null;
                    }}
                  />
                  <CommitInput
                    label="Docker network CIDR"
                    mono
                    value={network.cidr}
                    onCommit={(cidr) => {
                      if (parseCidr(cidr) === null) {
                        return 'Use an IPv4 CIDR such as 172.18.0.0/16, with the host bits set to zero.';
                      }
                      const clash = host.dockerNetworks.find(
                        (n) => n.id !== network.id && cidrsOverlap(n.cidr, cidr),
                      );
                      if (clash) return `${cidr} overlaps ${clash.name} (${clash.cidr}).`;
                      updateHost(host, (draft) => {
                        const target = draft.dockerNetworks.find((n) => n.id === network.id);
                        if (target) target.cidr = cidr;
                      });
                      return null;
                    }}
                  />
                </div>
                <button
                  type="button"
                  title="Delete Docker network"
                  aria-label="Delete Docker network"
                  className="mt-2 text-white/35 hover:text-red-400"
                  onClick={() => {
                    labStore.getState().removeDockerNetwork(host.id, network.id);
                  }}
                >
                  <Trash2 className="size-4" />
                </button>
              </div>
            </li>
          ))}
        </ul>
        <button
          type="button"
          className={addButton}
          onClick={() => {
            labStore.getState().addDockerNetwork(host.id);
          }}
        >
          <Plus className="size-4" />
          Add Docker network
        </button>
      </section>
    </div>
  );
}

export function ServicesPane({ host }: { host: Host }) {
  const nodes = useLab((s) => s.project?.graph.nodes);
  const placed = (nodes ?? []).filter((n) => n.placement?.hostId === host.id);
  if (placed.length === 0) {
    return <p className="text-xs text-white/45">No service runs on this server yet.</p>;
  }
  return (
    <ul className="space-y-1">
      {placed.map((node) => (
        <li key={node.id}>
          <button
            type="button"
            className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-sm text-white/80 hover:bg-white/5"
            onClick={() => {
              labStore.getState().select({ type: 'service', id: node.id });
            }}
          >
            <span className="font-mono">{node.name}</span>
            <span className="text-xs text-white/40">{node.kind}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function HostInspector({ host }: { host: Host }) {
  return (
    <InspectorShell
      resetKey={host.id}
      eyebrow={HOST_PROVIDERS[host.provider].machineLabel}
      title={host.name}
      tabs={[
        { id: 'settings', label: 'Settings', content: <SettingsPane host={host} /> },
        { id: 'firewall', label: 'Firewall', content: <FirewallPane host={host} /> },
        { id: 'networks', label: 'Networks', content: <NetworksPane host={host} /> },
        { id: 'services', label: 'Services', content: <ServicesPane host={host} /> },
      ]}
    />
  );
}
