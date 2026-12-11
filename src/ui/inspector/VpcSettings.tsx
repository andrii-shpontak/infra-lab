import { Plus, Trash2 } from 'lucide-react';
import type { PrivateNetwork, Subnet } from '../../engine';
import { browserRandom, labStore, useLab } from '../../store';
import { CommitInput, Field, Select, Toggle } from '../fields';
import { HelpTip } from '../HelpTip';
import {
  nextSubnet,
  removeSubnetProblem,
  subnetEditProblem,
  subnetIsPublic,
  zoneOptions,
} from './cloudLogic';

const sectionTitle = 'text-xs font-semibold uppercase tracking-wide text-white/50';

const ROUTES: readonly { value: Subnet['route']; label: string }[] = [
  { value: 'internet-gateway', label: 'Internet gateway' },
  { value: 'nat-gateway', label: 'NAT gateway' },
  { value: 'none', label: 'None' },
];

export function VpcSettings({ network }: { network: PrivateNetwork }) {
  const hosts = useLab((s) => s.project?.graph.hosts);
  if (!hosts) return null;
  const toast = (text: string): void => {
    labStore.getState().showToast('error', text);
  };
  const editSubnet = (id: string, change: (subnet: Subnet) => void): void => {
    labStore.getState().updateNetwork(network.id, (draft) => {
      const target = draft.subnets.find((s) => s.id === id);
      if (target) change(target);
    });
  };
  const natCandidates = network.subnets.filter(
    (subnet) => subnetIsPublic(subnet) && !network.natGatewaySubnetIds.includes(subnet.id),
  );

  return (
    <div className="space-y-5">
      <section className="space-y-3">
        <div className="flex items-center gap-1.5">
          <h3 className={sectionTitle}>Subnets</h3>
          <HelpTip topic="awsSubnets" />
        </div>
        <ul className="space-y-2">
          {network.subnets.map((subnet) => (
            <li
              key={subnet.id}
              className="space-y-2 rounded-lg border border-white/10 bg-white/[0.02] p-3"
            >
              <div className="flex items-start gap-2">
                <div className="grid min-w-0 flex-1 grid-cols-2 gap-2">
                  <Field label="Name">
                    <CommitInput
                      label="Subnet name"
                      mono
                      value={subnet.name}
                      onCommit={(name) => {
                        const problem = subnetEditProblem(network, hosts, subnet.id, { name });
                        if (problem !== null) return problem;
                        editSubnet(subnet.id, (s) => {
                          s.name = name;
                        });
                        return null;
                      }}
                    />
                  </Field>
                  <Field label="CIDR">
                    <CommitInput
                      label="Subnet CIDR"
                      mono
                      value={subnet.cidr}
                      onCommit={(cidr) => {
                        const problem = subnetEditProblem(network, hosts, subnet.id, { cidr });
                        if (problem !== null) return problem;
                        editSubnet(subnet.id, (s) => {
                          s.cidr = cidr;
                        });
                        return null;
                      }}
                    />
                  </Field>
                </div>
                <button
                  type="button"
                  title="Remove subnet"
                  aria-label="Remove subnet"
                  className="mt-6 text-white/35 hover:text-red-400"
                  onClick={() => {
                    const problem = removeSubnetProblem(network, hosts, subnet.id);
                    if (problem !== null) {
                      toast(problem);
                      return;
                    }
                    labStore.getState().updateNetwork(network.id, (draft) => {
                      draft.subnets = draft.subnets.filter((s) => s.id !== subnet.id);
                    });
                  }}
                >
                  <Trash2 className="size-4" />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Availability zone">
                  <Select
                    label="Subnet availability zone"
                    value={subnet.availabilityZone}
                    options={zoneOptions(network).map((zone) => ({ value: zone, label: zone }))}
                    onChange={(zone) => {
                      editSubnet(subnet.id, (s) => {
                        s.availabilityZone = zone;
                      });
                    }}
                  />
                </Field>
                <Field label="Route">
                  <Select
                    label="Subnet default route"
                    value={subnet.route}
                    options={ROUTES}
                    onChange={(route) => {
                      const problem = subnetEditProblem(network, hosts, subnet.id, { route });
                      if (problem !== null) {
                        toast(problem);
                        return;
                      }
                      editSubnet(subnet.id, (s) => {
                        s.route = route;
                      });
                    }}
                  />
                </Field>
              </div>
              <p
                className={`text-[11px] ${subnetIsPublic(subnet) ? 'text-emerald-300' : 'text-sky-300'}`}
              >
                {subnetIsPublic(subnet)
                  ? network.internetGateway
                    ? 'Public: 0.0.0.0/0 goes to the internet gateway'
                    : 'Routed to an internet gateway that is not attached: not really public'
                  : subnet.route === 'nat-gateway'
                    ? network.natGatewaySubnetIds.length > 0
                      ? 'Private with outbound access through the NAT gateway'
                      : 'Routed to a NAT gateway that does not exist yet: no outbound access'
                    : 'Private: no route to the internet'}
              </p>
            </li>
          ))}
        </ul>
        <button
          type="button"
          className="flex w-full items-center justify-center gap-2 rounded-md border border-white/10 px-3 py-2 text-sm text-white/80 hover:bg-white/5"
          onClick={() => {
            const subnet = nextSubnet(network, browserRandom.id());
            if (subnet === null) {
              toast('No free /24 is left in this VPC range.');
              return;
            }
            labStore.getState().updateNetwork(network.id, (draft) => {
              draft.subnets.push(subnet);
            });
          }}
        >
          <Plus className="size-4" />
          Add subnet
        </button>
      </section>
      <section className="space-y-2">
        <h3 className={sectionTitle}>Internet gateway</h3>
        <Toggle
          label="Internet gateway"
          checked={network.internetGateway}
          onChange={(internetGateway) => {
            labStore.getState().updateNetwork(network.id, (draft) => {
              draft.internetGateway = internetGateway;
            });
          }}
        />
        <p className="text-xs text-white/45">
          The VPC door to the internet. A subnet is public only when it is attached and the subnet
          route points at it.
        </p>
      </section>
      <section className="space-y-2">
        <div className="flex items-center gap-1.5">
          <h3 className={sectionTitle}>NAT gateway</h3>
          <HelpTip topic="awsNat" />
        </div>
        {network.natGatewaySubnetIds.length === 0 && (
          <p className="text-xs text-white/45">
            No NAT gateway: private subnets cannot start connections to the internet.
          </p>
        )}
        <ul className="space-y-1">
          {network.natGatewaySubnetIds.map((id) => (
            <li key={id} className="flex items-center justify-between text-sm">
              <span className="font-mono text-white/80">
                in {network.subnets.find((s) => s.id === id)?.name ?? 'unknown'}
              </span>
              <button
                type="button"
                title="Remove NAT gateway"
                aria-label="Remove NAT gateway"
                className="text-white/35 hover:text-red-400"
                onClick={() => {
                  labStore.getState().updateNetwork(network.id, (draft) => {
                    draft.natGatewaySubnetIds = draft.natGatewaySubnetIds.filter((s) => s !== id);
                  });
                }}
              >
                <Trash2 className="size-4" />
              </button>
            </li>
          ))}
        </ul>
        {natCandidates.length > 0 ? (
          <Select
            label="Add a NAT gateway"
            value=""
            options={[
              { value: '', label: 'Add a NAT gateway in…' },
              ...natCandidates.map((subnet) => ({
                value: subnet.id,
                label: `${subnet.name} · ${subnet.availabilityZone}`,
              })),
            ]}
            onChange={(id) => {
              if (id === '') return;
              labStore.getState().updateNetwork(network.id, (draft) => {
                draft.natGatewaySubnetIds.push(id);
              });
            }}
          />
        ) : (
          network.natGatewaySubnetIds.length === 0 && (
            <p className="text-xs text-amber-300">
              A NAT gateway must sit in a public subnet. Route one subnet to the internet gateway
              first.
            </p>
          )
        )}
      </section>
    </div>
  );
}
