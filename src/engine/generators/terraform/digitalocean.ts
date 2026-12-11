import type { Host } from '../../model/types';
import { hostAt, addVariable, type TfContext } from './context';
import { Hcl, tfId, tfList, tfPorts, tfResource, tfStr, tfData } from './hcl';
import { DIGITALOCEAN_SIZES, pickSize } from './sizes';

function writeDroplet(ctx: TfContext, w: Hcl, host: Host): void {
  const id = tfId(host.name);
  const size = pickSize(DIGITALOCEAN_SIZES, host.size);
  if (!size.fits) {
    ctx.notes.push({
      message: `${host.name} wants ${String(host.size.cpu)} vCPU and ${String(host.size.memoryMb)} MB, more than the largest size this generator knows (${size.name}): edit size by hand.`,
      at: hostAt(host.id),
    });
  }
  const vpc = ctx.graph.networks.find(
    (network) =>
      network.kind === 'vpc' &&
      network.provider === 'digitalocean' &&
      host.interfaces.some((iface) => iface.networkId === network.id),
  );
  w.span(hostAt(host.id), () => {
    w.block(tfResource('digitalocean_droplet', id), () => {
      w.attrs([
        ['name', tfStr(host.name)],
        ['size', tfStr(size.name)],
        ['image', tfStr('ubuntu-24-04-x64')],
        ['region', tfStr(host.region)],
        ['ssh_keys', tfList(['digitalocean_ssh_key.default.fingerprint'])],
        ...(vpc === undefined
          ? []
          : [['vpc_uuid', `digitalocean_vpc.${tfId(vpc.name)}.id`] as const]),
      ]);
    });
    if (host.publicIp !== null) {
      ctx.valueRefs.set(host.publicIp, `digitalocean_droplet.${id}.ipv4_address`);
      ctx.outputs.push({
        name: `${id}_ipv4`,
        value: `digitalocean_droplet.${id}.ipv4_address`,
        description: `Public IPv4 address of ${host.name}`,
        at: hostAt(host.id),
      });
    }
  });
}

function writeFirewall(w: Hcl, host: Host): void {
  const id = tfId(host.name);
  w.span(hostAt(host.id), () => {
    w.block(tfResource('digitalocean_firewall', id), () => {
      w.attrs([
        ['name', tfStr(`${host.name}-fw`)],
        ['droplet_ids', tfList([`digitalocean_droplet.${id}.id`])],
      ]);
      for (const rule of host.cloudFirewall.inbound) {
        w.line();
        w.block('inbound_rule', () => {
          w.attrs([
            ['protocol', tfStr(rule.protocol)],
            ['port_range', tfStr(tfPorts(rule.ports.from, rule.ports.to))],
            ['source_addresses', tfList([tfStr(rule.source)])],
          ]);
        });
      }
      // A DigitalOcean firewall drops outbound traffic that no rule allows; the model has no egress rules.
      for (const protocol of ['tcp', 'udp']) {
        w.line();
        w.block('outbound_rule', () => {
          w.attrs([
            ['protocol', tfStr(protocol)],
            ['port_range', tfStr('1-65535')],
            ['destination_addresses', tfList([tfStr('0.0.0.0/0'), tfStr('::/0')])],
          ]);
        });
      }
      w.line();
      w.block('outbound_rule', () => {
        w.attrs([
          ['protocol', tfStr('icmp')],
          ['destination_addresses', tfList([tfStr('0.0.0.0/0'), tfStr('::/0')])],
        ]);
      });
    });
  });
}

function writeCluster(ctx: TfContext, w: Hcl, host: Host): void {
  const cluster = host.kubernetes;
  if (cluster === null) return;
  const id = tfId(host.name);
  const [firstPool, ...otherPools] = cluster.nodePools;
  w.span(hostAt(host.id), () => {
    w.block(tfData('digitalocean_kubernetes_versions', id), () => {
      w.attrs([['version_prefix', tfStr(`${cluster.version}.`)]]);
    });
    w.line();
    w.block(tfResource('digitalocean_kubernetes_cluster', id), () => {
      w.attrs([
        ['name', tfStr(host.name)],
        ['region', tfStr(host.region)],
        ['version', `data.digitalocean_kubernetes_versions.${id}.latest_version`],
      ]);
      if (firstPool !== undefined) {
        w.line();
        w.block('node_pool', () => {
          w.attrs([
            ['name', tfStr(firstPool.name)],
            ['size', tfStr(pickSize(DIGITALOCEAN_SIZES, firstPool.size).name)],
            ['node_count', String(firstPool.count)],
          ]);
        });
      }
    });
    for (const pool of otherPools) {
      w.line();
      w.block(tfResource('digitalocean_kubernetes_node_pool', `${id}_${tfId(pool.name)}`), () => {
        w.attrs([
          ['cluster_id', `digitalocean_kubernetes_cluster.${id}.id`],
          ['name', tfStr(pool.name)],
          ['size', tfStr(pickSize(DIGITALOCEAN_SIZES, pool.size).name)],
          ['node_count', String(pool.count)],
        ]);
      });
    }
  });
  ctx.outputs.push({
    name: `${id}_endpoint`,
    value: `digitalocean_kubernetes_cluster.${id}.endpoint`,
    description: `API endpoint of the ${host.name} cluster`,
    at: hostAt(host.id),
  });
}

export function digitaloceanFile(ctx: TfContext): Hcl | null {
  const { graph } = ctx;
  const droplets = graph.hosts.filter(
    (host) => host.provider === 'digitalocean' && host.kind === 'server',
  );
  const clusters = graph.hosts.filter(
    (host) =>
      host.provider === 'digitalocean' &&
      host.kind === 'kubernetes-cluster' &&
      host.kubernetes?.distribution === 'doks',
  );
  const vpcs = graph.networks.filter(
    (network) => network.kind === 'vpc' && network.provider === 'digitalocean',
  );
  if (droplets.length === 0 && clusters.length === 0 && vpcs.length === 0) return null;

  ctx.providers.add('digitalocean');
  addVariable(ctx, {
    name: 'do_token',
    description: 'DigitalOcean API token with read and write scope',
    sensitive: true,
  });
  const w = new Hcl();
  w.block('provider "digitalocean"', () => {
    w.attrs([['token', 'var.do_token']]);
  });

  if (droplets.length > 0) {
    addVariable(ctx, {
      name: 'ssh_public_key',
      description: 'Public SSH key that is allowed to log in to the servers',
      sensitive: false,
    });
    w.line();
    w.block(tfResource('digitalocean_ssh_key', 'default'), () => {
      w.attrs([
        ['name', tfStr('infra-lab')],
        ['public_key', 'var.ssh_public_key'],
      ]);
    });
  }

  for (const vpc of vpcs) {
    const region =
      droplets.find((host) => host.interfaces.some((iface) => iface.networkId === vpc.id))
        ?.region ?? 'fra1';
    w.line();
    w.span({ type: 'network', id: vpc.id }, () => {
      w.block(tfResource('digitalocean_vpc', tfId(vpc.name)), () => {
        w.attrs([
          ['name', tfStr(vpc.name)],
          ['region', tfStr(region)],
          ['ip_range', tfStr(vpc.cidr)],
        ]);
      });
    });
  }

  for (const host of droplets) {
    w.line();
    writeDroplet(ctx, w, host);
    if (host.cloudFirewall.enabled) {
      w.line();
      writeFirewall(w, host);
    }
  }
  for (const host of clusters) {
    w.line();
    writeCluster(ctx, w, host);
  }
  return w;
}
