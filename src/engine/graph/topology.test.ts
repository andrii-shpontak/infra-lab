import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../counterRandom';
import type { Host, InfraGraph, InfraNode } from '../model/types';
import { app, first, graphWithHosts } from '../testing';
import { createDockerNetwork, createPrivateNetwork } from './factories';
import {
  addHost,
  addNetwork,
  attachHost,
  detachHost,
  placeService,
  removeDockerNetwork,
  removeHost,
  removeNetwork,
  renameHost,
  renameNetwork,
  setInterfaceSubnet,
  unplaceService,
} from './topology';

function setup(...providers: Parameters<typeof graphWithHosts>): {
  graph: InfraGraph;
  hosts: Host[];
  api: InfraNode;
  db: InfraNode;
} {
  const { graph, hosts } = graphWithHosts(...providers);
  const api = app('api');
  const db = app('db');
  graph.nodes.push(api, db);
  return { graph, hosts, api, db };
}

const reasonOf = (result: { ok: boolean; reason?: string }): string => {
  if (result.ok) throw new Error('expected failure');
  return result.reason ?? '';
};

describe('hosts', () => {
  it('addHost appends', () => {
    const { graph, hosts } = setup();
    expect(hosts).toEqual([]);
    const other = graphWithHosts('aws').hosts[0];
    if (!other) throw new Error('host expected');
    addHost(graph, other);
    expect(graph.hosts).toEqual([other]);
  });

  it('removeHost un-places its services and leaves others alone', () => {
    const { graph, hosts, api, db } = setup('aws', 'hetzner');
    const [aws, hetzner] = hosts;
    if (!aws || !hetzner) throw new Error('hosts expected');
    placeService(graph, api.id, aws.id);
    placeService(graph, db.id, hetzner.id);
    removeHost(graph, aws.id);
    expect(graph.hosts.map((h) => h.id)).toEqual([hetzner.id]);
    expect(api.placement).toBeNull();
    expect(db.placement?.hostId).toBe(hetzner.id);
  });

  it('removeHost on an unknown id changes nothing', () => {
    const { graph } = setup('aws');
    removeHost(graph, 'ghost');
    expect(graph.hosts).toHaveLength(1);
  });

  it('renameHost renames, rejects bad and duplicate names, and tolerates the same name', () => {
    const { graph, hosts } = setup('aws', 'hetzner');
    const [aws, hetzner] = hosts;
    if (!aws || !hetzner) throw new Error('hosts expected');
    expect(renameHost(graph, aws.id, 'app-1')).toMatchObject({ ok: true });
    expect(aws.name).toBe('app-1');
    expect(reasonOf(renameHost(graph, aws.id, 'Bad_Name'))).toContain('Name must be');
    expect(reasonOf(renameHost(graph, aws.id, hetzner.name))).toBe(
      `Another server is already named "${hetzner.name}".`,
    );
    expect(renameHost(graph, aws.id, 'app-1')).toMatchObject({ ok: true });
    expect(reasonOf(renameHost(graph, 'ghost', 'x'))).toBe('Server not found.');
  });

  it('a server may share a name with a service', () => {
    const { graph, hosts } = setup('aws');
    expect(renameHost(graph, first(hosts).id, 'api')).toMatchObject({ ok: true });
  });
});

describe('networks', () => {
  it('renameNetwork validates like renameHost', () => {
    const { graph } = setup();
    const random = createCounterRandom();
    const one = createPrivateNetwork('wireguard', null, graph, random);
    addNetwork(graph, one);
    const two = createPrivateNetwork('wireguard', null, graph, random);
    addNetwork(graph, two);
    expect(renameNetwork(graph, one.id, 'mesh')).toMatchObject({ ok: true });
    expect(one.name).toBe('mesh');
    expect(reasonOf(renameNetwork(graph, two.id, 'mesh'))).toBe(
      'Another network is already named "mesh".',
    );
    expect(reasonOf(renameNetwork(graph, two.id, '-x'))).toContain('Name must be');
    expect(reasonOf(renameNetwork(graph, 'ghost', 'x'))).toBe('Network not found.');
  });

  it('removeNetwork drops the interfaces of every host in it, but only those', () => {
    const { graph, hosts } = setup('aws', 'hetzner');
    const random = createCounterRandom();
    const keep = createPrivateNetwork('wireguard', null, graph, random);
    addNetwork(graph, keep);
    const drop = createPrivateNetwork('wireguard', null, graph, random);
    addNetwork(graph, drop);
    for (const host of hosts) {
      attachHost(graph, host.id, keep.id);
      attachHost(graph, host.id, drop.id);
    }
    removeNetwork(graph, drop.id);
    expect(graph.networks.map((n) => n.id)).toEqual([keep.id]);
    for (const host of hosts) expect(host.interfaces.map((i) => i.networkId)).toEqual([keep.id]);
  });
});

describe('attachHost / detachHost', () => {
  it('assigns the next free address, skipping .1', () => {
    const { graph, hosts } = setup('aws', 'hetzner');
    const [aws, hetzner] = hosts;
    if (!aws || !hetzner) throw new Error('hosts expected');
    const wg = createPrivateNetwork('wireguard', null, graph, createCounterRandom());
    addNetwork(graph, wg);
    expect(attachHost(graph, aws.id, wg.id)).toMatchObject({ ok: true });
    expect(attachHost(graph, hetzner.id, wg.id)).toMatchObject({ ok: true });
    expect(aws.interfaces).toEqual([{ networkId: wg.id, ip: '10.100.0.2', subnetId: null }]);
    expect(hetzner.interfaces).toEqual([{ networkId: wg.id, ip: '10.100.0.3', subnetId: null }]);
  });

  it('refuses a VPC of another provider and names both providers', () => {
    const { graph, hosts } = setup('hetzner');
    const vpc = createPrivateNetwork('vpc', 'aws', graph, createCounterRandom());
    addNetwork(graph, vpc);
    expect(reasonOf(attachHost(graph, first(hosts).id, vpc.id))).toBe(
      'AWS VPC only accepts AWS machines. Join servers across providers with a WireGuard network instead.',
    );
    expect(first(hosts).interfaces).toEqual([]);
  });

  it('accepts a VPC of the same provider, and WireGuard from anywhere', () => {
    const { graph, hosts } = setup('aws', 'home');
    const random = createCounterRandom();
    const vpc = createPrivateNetwork('vpc', 'aws', graph, random);
    const wg = createPrivateNetwork('wireguard', null, graph, random);
    addNetwork(graph, vpc);
    addNetwork(graph, wg);
    const [aws, home] = hosts;
    if (!aws || !home) throw new Error('hosts expected');
    expect(attachHost(graph, aws.id, vpc.id).ok).toBe(true);
    expect(attachHost(graph, home.id, wg.id).ok).toBe(true);
    expect(attachHost(graph, home.id, vpc.id).ok).toBe(false);
  });

  it('refuses to join the same network twice', () => {
    const { graph, hosts } = setup('aws');
    const wg = createPrivateNetwork('wireguard', null, graph, createCounterRandom());
    addNetwork(graph, wg);
    attachHost(graph, first(hosts).id, wg.id);
    expect(reasonOf(attachHost(graph, first(hosts).id, wg.id))).toBe(
      `${first(hosts).name} is already in ${wg.name}.`,
    );
    expect(first(hosts).interfaces).toHaveLength(1);
  });

  it('refuses when the network is full', () => {
    const { graph, hosts } = setup('aws', 'hetzner');
    const [aws, hetzner] = hosts;
    if (!aws || !hetzner) throw new Error('hosts expected');
    addNetwork(graph, {
      id: 'tiny',
      name: 'tiny',
      kind: 'wireguard',
      provider: null,
      cidr: '10.9.0.0/30',
      subnets: [],
      internetGateway: false,
      natGatewaySubnetIds: [],
    });
    expect(attachHost(graph, aws.id, 'tiny').ok).toBe(true);
    expect(reasonOf(attachHost(graph, hetzner.id, 'tiny'))).toContain('no free addresses');
    expect(hetzner.interfaces).toEqual([]);
  });

  it('reports unknown hosts and networks', () => {
    const { graph, hosts } = setup('aws');
    expect(reasonOf(attachHost(graph, 'ghost', 'x'))).toBe('Server not found.');
    expect(reasonOf(attachHost(graph, first(hosts).id, 'ghost'))).toBe('Network not found.');
  });

  it('detachHost removes only that interface and frees the address', () => {
    const { graph, hosts } = setup('aws', 'hetzner');
    const [aws, hetzner] = hosts;
    if (!aws || !hetzner) throw new Error('hosts expected');
    const wg = createPrivateNetwork('wireguard', null, graph, createCounterRandom());
    addNetwork(graph, wg);
    attachHost(graph, aws.id, wg.id);
    attachHost(graph, hetzner.id, wg.id);
    expect(detachHost(graph, aws.id, wg.id).ok).toBe(true);
    expect(aws.interfaces).toEqual([]);
    expect(hetzner.interfaces).toHaveLength(1);
    attachHost(graph, aws.id, wg.id);
    expect(aws.interfaces[0]?.ip).toBe('10.100.0.2');
  });

  it('detachHost fails when the host is not in the network or does not exist', () => {
    const { graph, hosts } = setup('aws');
    const wg = createPrivateNetwork('wireguard', null, graph, createCounterRandom());
    addNetwork(graph, wg);
    expect(reasonOf(detachHost(graph, first(hosts).id, wg.id))).toContain('is not in');
    expect(reasonOf(detachHost(graph, 'ghost', wg.id))).toBe('Server not found.');
  });
});

describe('placeService', () => {
  it('places an undeployed service on the first Docker network', () => {
    const { graph, hosts, api } = setup('aws');
    const host = first(hosts);
    expect(placeService(graph, api.id, host.id).ok).toBe(true);
    expect(api.placement).toEqual({
      hostId: host.id,
      dockerNetworkIds: [first(host.dockerNetworks).id],
      publish: [],
      kubernetes: null,
    });
  });

  it('moving to a new host resets Docker networks but keeps publish', () => {
    const { graph, hosts, api } = setup('aws', 'hetzner');
    const [aws, hetzner] = hosts;
    if (!aws || !hetzner) throw new Error('hosts expected');
    const extra = createDockerNetwork(aws, createCounterRandom());
    aws.dockerNetworks.push(extra);
    placeService(graph, api.id, aws.id);
    const publish = [
      {
        hostAddress: '0.0.0.0' as const,
        hostPort: 80,
        containerPort: 3000,
        protocol: 'tcp' as const,
      },
    ];
    if (!api.placement) throw new Error('placement expected');
    api.placement.dockerNetworkIds = [extra.id];
    api.placement.publish = publish;

    expect(placeService(graph, api.id, hetzner.id).ok).toBe(true);
    expect(api.placement).toEqual({
      hostId: hetzner.id,
      dockerNetworkIds: [first(hetzner.dockerNetworks).id],
      publish,
      kubernetes: null,
    });
  });

  it('placing on the same host changes nothing', () => {
    const { graph, hosts, api } = setup('aws');
    const host = first(hosts);
    const extra = createDockerNetwork(host, createCounterRandom());
    host.dockerNetworks.push(extra);
    placeService(graph, api.id, host.id);
    if (!api.placement) throw new Error('placement expected');
    api.placement.dockerNetworkIds = [extra.id];
    const before = structuredClone(api.placement);
    expect(placeService(graph, api.id, host.id)).toMatchObject({ ok: true });
    expect(api.placement).toEqual(before);
  });

  it('refuses a host without Docker networks and leaves the service where it was', () => {
    const { graph, hosts, api } = setup('aws', 'hetzner');
    const [aws, hetzner] = hosts;
    if (!aws || !hetzner) throw new Error('hosts expected');
    hetzner.dockerNetworks = [];
    placeService(graph, api.id, aws.id);
    const before = structuredClone(api.placement);
    expect(reasonOf(placeService(graph, api.id, hetzner.id))).toBe(
      `${hetzner.name} has no Docker network. Add one first.`,
    );
    expect(api.placement).toEqual(before);
  });

  it('reports unknown services and hosts', () => {
    const { graph, hosts } = setup('aws');
    expect(reasonOf(placeService(graph, 'ghost', first(hosts).id))).toBe('Service not found.');
    expect(reasonOf(placeService(graph, 'api', 'ghost'))).toBe('Server not found.');
  });
});

describe('unplaceService', () => {
  it('clears the placement', () => {
    const { graph, hosts, api } = setup('aws');
    placeService(graph, api.id, first(hosts).id);
    expect(unplaceService(graph, api.id).ok).toBe(true);
    expect(api.placement).toBeNull();
  });
  it('is a no-op success when the service is not deployed, and fails for unknown ids', () => {
    const { graph, api } = setup('aws');
    expect(unplaceService(graph, api.id).ok).toBe(true);
    expect(reasonOf(unplaceService(graph, 'ghost'))).toBe('Service not found.');
  });
});

describe('removeDockerNetwork', () => {
  it("removes the network from the host and from its services' placements", () => {
    const { graph, hosts, api, db } = setup('aws', 'hetzner');
    const [aws, hetzner] = hosts;
    if (!aws || !hetzner) throw new Error('hosts expected');
    const extra = createDockerNetwork(aws, createCounterRandom());
    aws.dockerNetworks.push(extra);
    placeService(graph, api.id, aws.id);
    placeService(graph, db.id, hetzner.id);
    if (!api.placement) throw new Error('placement expected');
    api.placement.dockerNetworkIds.push(extra.id);
    const defaultId = first(aws.dockerNetworks).id;

    expect(removeDockerNetwork(graph, aws.id, extra.id).ok).toBe(true);
    expect(aws.dockerNetworks.map((n) => n.id)).toEqual([defaultId]);
    expect(api.placement.dockerNetworkIds).toEqual([defaultId]);

    expect(removeDockerNetwork(graph, aws.id, defaultId).ok).toBe(true);
    expect(api.placement.dockerNetworkIds).toEqual([]);
    expect(db.placement?.dockerNetworkIds).toHaveLength(1);
  });
  it('fails for unknown hosts and networks', () => {
    const { graph, hosts } = setup('aws');
    expect(reasonOf(removeDockerNetwork(graph, 'ghost', 'x'))).toBe('Server not found.');
    expect(reasonOf(removeDockerNetwork(graph, first(hosts).id, 'ghost'))).toContain(
      'no such Docker network',
    );
  });
});

describe('setInterfaceSubnet', () => {
  function awsSetup() {
    const { graph, hosts } = graphWithHosts('aws');
    const vpc = createPrivateNetwork('vpc', 'aws', graph, createCounterRandom());
    addNetwork(graph, vpc);
    const host = first(hosts);
    attachHost(graph, host.id, vpc.id);
    return { graph, host, vpc };
  }

  it('moves the interface into the chosen subnet with a free address inside it', () => {
    const { graph, host, vpc } = awsSetup();
    const privateSubnet = vpc.subnets.find((s) => s.name === 'private-a');
    const current = host.interfaces[0]?.subnetId ?? null;
    const result = setInterfaceSubnet(graph, host.id, vpc.id, current, privateSubnet?.id ?? '');
    expect(result.ok).toBe(true);
    expect(host.interfaces[0]).toMatchObject({ subnetId: privateSubnet?.id, ip: '10.0.11.2' });
  });

  it('refuses an unknown subnet and leaves the interface alone', () => {
    const { graph, host, vpc } = awsSetup();
    const before = structuredClone(host.interfaces);
    const current = host.interfaces[0]?.subnetId ?? null;
    expect(reasonOf(setInterfaceSubnet(graph, host.id, vpc.id, current, 'nope'))).toContain(
      'no such subnet',
    );
    expect(host.interfaces).toEqual(before);
  });
});
