import { Trash2 } from 'lucide-react';
import {
  HOST_PROVIDERS,
  NODE_NAME_PATTERN,
  cidrsOverlap,
  parseCidr,
  type PrivateNetwork,
} from '../../engine';
import { labStore, useLab } from '../../store';
import type { HelpTopic } from '../../content/help';
import { CommitInput, Field } from '../fields';
import { InspectorShell } from './InspectorShell';
import { VpcSettings } from './VpcSettings';

function ReadOnly({ label, value, help }: { label: string; value: string; help?: HelpTopic }) {
  return (
    <Field label={label} help={help}>
      <div className="rounded-md border border-white/10 bg-white/5 px-2.5 py-1.5 text-sm text-white/60">
        {value}
      </div>
    </Field>
  );
}

function Body({ network }: { network: PrivateNetwork }) {
  const graph = useLab((s) => s.project?.graph);
  if (!graph) return null;
  const members = graph.hosts.flatMap((host) => {
    const ips = host.interfaces.filter((i) => i.networkId === network.id).map((i) => i.ip);
    return ips.length > 0 ? [{ host, ips }] : [];
  });

  return (
    <div className="space-y-4">
      <Field label="Name">
        <CommitInput
          label="Network name"
          mono
          value={network.name}
          onCommit={(name) => {
            if (!NODE_NAME_PATTERN.test(name)) {
              return 'Name must be 1-63 characters: lower-case letters, digits and hyphens, starting with a letter and not ending with a hyphen.';
            }
            if (graph.networks.some((n) => n.id !== network.id && n.name === name)) {
              return `Another network is already named "${name}".`;
            }
            labStore.getState().renameNetwork(network.id, name);
            return null;
          }}
        />
      </Field>
      <ReadOnly
        label="Kind"
        help={network.provider === 'aws' && network.kind === 'vpc' ? 'awsVpc' : 'privateNetwork'}
        value={network.kind === 'wireguard' ? 'WireGuard overlay' : 'Provider VPC'}
      />
      <ReadOnly
        label="Provider"
        value={network.provider ? HOST_PROVIDERS[network.provider].label : 'Any (self-managed)'}
      />
      <Field label="CIDR">
        {members.length > 0 || network.subnets.length > 0 ? (
          <>
            <div className="rounded-md border border-white/10 bg-white/5 px-2.5 py-1.5 font-mono text-sm text-white/60">
              {network.cidr}
            </div>
            <p className="text-xs text-white/45">
              Servers or subnets already use this range. Remove them to change it.
            </p>
          </>
        ) : (
          <CommitInput
            label="Network CIDR"
            mono
            value={network.cidr}
            onCommit={(cidr) => {
              if (parseCidr(cidr) === null) {
                return 'Use an IPv4 CIDR such as 10.0.0.0/16, with the host bits set to zero.';
              }
              const clash = graph.networks.find(
                (n) => n.id !== network.id && cidrsOverlap(n.cidr, cidr),
              );
              if (clash) return `${cidr} overlaps ${clash.name} (${clash.cidr}).`;
              labStore.getState().updateNetwork(network.id, (draft) => {
                draft.cidr = cidr;
              });
              return null;
            }}
          />
        )}
      </Field>
      {network.kind === 'vpc' && network.provider === 'aws' && <VpcSettings network={network} />}
      <Field label="Servers">
        {members.length === 0 ? (
          <p className="text-xs text-white/45">
            No server has joined yet. Join one from its Networks tab.
          </p>
        ) : (
          <ul className="space-y-1">
            {members.map(({ host, ips }) => (
              <li key={host.id} className="flex justify-between text-sm">
                <button
                  type="button"
                  className="font-mono text-violet-300 hover:underline"
                  onClick={() => {
                    labStore.getState().select({ type: 'host', id: host.id });
                  }}
                >
                  {host.name}
                </button>
                <span className="font-mono text-xs text-white/50">{ips.join(', ')}</span>
              </li>
            ))}
          </ul>
        )}
      </Field>
      <button
        type="button"
        className="flex w-full items-center justify-center gap-2 rounded-md border border-red-500/30 px-3 py-2 text-sm text-red-300 hover:bg-red-500/10"
        onClick={() => {
          labStore.getState().removeNetwork(network.id);
        }}
      >
        <Trash2 className="size-4" />
        Delete network
      </button>
    </div>
  );
}

export function NetworkInspector({ network }: { network: PrivateNetwork }) {
  return (
    <InspectorShell
      resetKey={network.id}
      eyebrow={network.kind === 'wireguard' ? 'WireGuard network' : 'VPC'}
      title={network.name}
      tabs={[{ id: 'settings', label: 'Settings', content: <Body network={network} /> }]}
    />
  );
}
