import type { Host, PrivateNetwork } from '../../model/types';
import { hostAt, addVariable, type TfContext } from './context';
import { Hcl, tfId, tfList, tfPorts, tfResource, tfStr } from './hcl';
import { HETZNER_SIZES, pickSize } from './sizes';

const NETWORK_ZONES: Readonly<Record<string, string>> = {
  fsn1: 'eu-central',
  nbg1: 'eu-central',
  hel1: 'eu-central',
  ash: 'us-east',
};

const isHetznerNetwork = (network: PrivateNetwork): boolean =>
  network.kind === 'vpc' && network.provider === 'hetzner';

function writeServer(ctx: TfContext, w: Hcl, host: Host): void {
  const id = tfId(host.name);
  const size = pickSize(HETZNER_SIZES, host.size);
  if (!size.fits) {
    ctx.notes.push({
      message: `${host.name} wants ${String(host.size.cpu)} vCPU and ${String(host.size.memoryMb)} MB, more than the largest size this generator knows (${size.name}): edit server_type by hand.`,
      at: hostAt(host.id),
    });
  }
  w.span(hostAt(host.id), () => {
    w.block(tfResource('hcloud_server', id), () => {
      w.attrs([
        ['name', tfStr(host.name)],
        ['server_type', tfStr(size.name)],
        ['image', tfStr('ubuntu-24.04')],
        ['location', tfStr(host.region)],
        ['ssh_keys', tfList(['hcloud_ssh_key.default.id'])],
      ]);
      if (host.publicIp === null) {
        w.line();
        w.block('public_net', () => {
          w.attrs([
            ['ipv4_enabled', 'false'],
            ['ipv6_enabled', 'false'],
          ]);
        });
      }
    });
    if (host.publicIp !== null) {
      ctx.valueRefs.set(host.publicIp, `hcloud_server.${id}.ipv4_address`);
      ctx.outputs.push({
        name: `${id}_ipv4`,
        value: `hcloud_server.${id}.ipv4_address`,
        description: `Public IPv4 address of ${host.name}`,
        at: hostAt(host.id),
      });
    }
  });
}

function writeFirewall(w: Hcl, host: Host): void {
  const id = tfId(host.name);
  w.span(hostAt(host.id), () => {
    w.block(tfResource('hcloud_firewall', id), () => {
      w.attrs([['name', tfStr(`${host.name}-fw`)]]);
      for (const rule of host.cloudFirewall.inbound) {
        w.line();
        w.block('rule', () => {
          w.attrs([
            ['direction', tfStr('in')],
            ['protocol', tfStr(rule.protocol)],
            ['port', tfStr(tfPorts(rule.ports.from, rule.ports.to))],
            ['source_ips', tfList([tfStr(rule.source)])],
            ['description', tfStr(rule.description)],
          ]);
        });
      }
    });
    w.line();
    w.block(tfResource('hcloud_firewall_attachment', id), () => {
      w.attrs([
        ['firewall_id', `hcloud_firewall.${id}.id`],
        ['server_ids', tfList([`hcloud_server.${id}.id`])],
      ]);
    });
  });
}

export function hetznerFile(ctx: TfContext): Hcl | null {
  const { graph } = ctx;
  const servers = graph.hosts.filter(
    (host) => host.provider === 'hetzner' && host.kind === 'server',
  );
  const networks = graph.networks.filter(isHetznerNetwork);
  if (servers.length === 0 && networks.length === 0) return null;

  ctx.providers.add('hcloud');
  addVariable(ctx, {
    name: 'hcloud_token',
    description: 'Hetzner Cloud API token (Project > Security > API tokens)',
    sensitive: true,
  });
  const w = new Hcl();
  w.block('provider "hcloud"', () => {
    w.attrs([['token', 'var.hcloud_token']]);
  });

  if (servers.length > 0) {
    addVariable(ctx, {
      name: 'ssh_public_key',
      description: 'Public SSH key that is allowed to log in to the servers',
      sensitive: false,
    });
    w.line();
    w.block(tfResource('hcloud_ssh_key', 'default'), () => {
      w.attrs([
        ['name', tfStr('infra-lab')],
        ['public_key', 'var.ssh_public_key'],
      ]);
    });
  }

  for (const network of networks) {
    const id = tfId(network.name);
    const members = servers.filter((host) =>
      host.interfaces.some((iface) => iface.networkId === network.id),
    );
    const zone = NETWORK_ZONES[members[0]?.region ?? ''] ?? 'eu-central';
    w.line();
    w.span({ type: 'network', id: network.id }, () => {
      w.block(tfResource('hcloud_network', id), () => {
        w.attrs([
          ['name', tfStr(network.name)],
          ['ip_range', tfStr(network.cidr)],
        ]);
      });
      w.line();
      w.block(tfResource('hcloud_network_subnet', id), () => {
        w.attrs([
          ['network_id', `hcloud_network.${id}.id`],
          ['type', tfStr('cloud')],
          ['network_zone', tfStr(zone)],
          ['ip_range', tfStr(network.cidr)],
        ]);
      });
    });
  }

  for (const host of servers) {
    const id = tfId(host.name);
    w.line();
    writeServer(ctx, w, host);
    for (const iface of host.interfaces) {
      const network = networks.find((candidate) => candidate.id === iface.networkId);
      if (network === undefined) continue;
      const networkId = tfId(network.name);
      w.line();
      w.span(hostAt(host.id), () => {
        w.block(tfResource('hcloud_server_network', `${id}_${networkId}`), () => {
          w.attrs([
            ['server_id', `hcloud_server.${id}.id`],
            ['network_id', `hcloud_network.${networkId}.id`],
            ['ip', tfStr(iface.ip)],
            ['depends_on', tfList([`hcloud_network_subnet.${networkId}`])],
          ]);
        });
      });
    }
    if (host.cloudFirewall.enabled) {
      w.line();
      writeFirewall(w, host);
    }
  }
  return w;
}
