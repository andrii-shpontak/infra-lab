import { describe, expect, it } from 'vitest';
import { defaultCloudflareSettings } from '../model/defaults';
import { createPrivateNetwork } from '../graph/factories';
import { addNetwork, attachHost } from '../graph/topology';
import { publishConflicts } from '../graph/validation';
import { parseProject } from '../model/schema';
import type { InfraGraph, InfraNode, LabProject } from '../model/types';
import { first, productionStack, PRODUCTION_ID } from '../testing';
import { addEnvironment, removeEnvironment, renameEnvironment } from './environments';
import { findNodeByName, nodesIn } from './helpers';
import type { CreatedEnvironment, NewEnvironmentSpec } from './types';

const spec = (overrides: Partial<NewEnvironmentSpec> = {}): NewEnvironmentSpec => ({
  name: 'staging',
  tier: 'staging',
  cloneFrom: PRODUCTION_ID,
  placement: 'none',
  ...overrides,
});

function created(result: CreatedEnvironment | { error: string }): CreatedEnvironment {
  if ('error' in result) throw new Error(result.error);
  return result;
}

const asProject = (graph: InfraGraph): LabProject => ({
  schemaVersion: 6,
  id: 'p',
  name: 'p',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  graph,
  layout: {},
});

const named = (graph: InfraGraph, environmentId: string, name: string): InfraNode => {
  const node = findNodeByName(graph, environmentId, name);
  if (node === undefined) throw new Error(`${name} expected`);
  return node;
};

describe('addEnvironment', () => {
  it('rejects an invalid or taken name and an unknown source', () => {
    const { graph, random } = productionStack();
    expect(addEnvironment(graph, spec({ name: 'Bad_Name' }), random)).toHaveProperty('error');
    expect(addEnvironment(graph, spec({ name: 'production' }), random)).toEqual({
      error: 'Another environment is already named "production".',
    });
    expect(addEnvironment(graph, spec({ cloneFrom: 'ghost' }), random)).toHaveProperty('error');
    expect(graph.environments).toHaveLength(1);
  });

  it('starts empty when nothing is copied', () => {
    const { graph, random } = productionStack();
    const result = created(addEnvironment(graph, spec({ cloneFrom: null }), random));
    expect(result.nodeIdMap.size).toBe(0);
    expect(nodesIn(graph, result.environmentId)).toEqual([]);
    expect(graph.environments.at(-1)).toEqual({
      id: result.environmentId,
      name: 'staging',
      tier: 'staging',
    });
  });

  it('copies every service under the same name with new ids and the new environment', () => {
    const { graph, random, api } = productionStack();
    const before = nodesIn(graph, PRODUCTION_ID).length;
    const result = created(addEnvironment(graph, spec(), random));
    const copies = nodesIn(graph, result.environmentId);
    expect(copies.map((n) => n.name)).toEqual(['caddy', 'api', 'postgres']);
    expect(nodesIn(graph, PRODUCTION_ID)).toHaveLength(before);
    expect(new Set(graph.nodes.map((n) => n.id)).size).toBe(graph.nodes.length);
    expect(result.nodeIdMap.get(api.id)).toBe(named(graph, result.environmentId, 'api').id);
    expect(parseProject(asProject(graph)).ok).toBe(true);
  });

  it('copies variables including secrets, and does not share them with the original', () => {
    const { graph, random, api } = productionStack();
    const result = created(addEnvironment(graph, spec(), random));
    const copy = named(graph, result.environmentId, 'api');
    expect(copy.variables).toEqual(api.variables);
    copy.variables[0] = { key: 'CHANGED', value: 'x', secret: false };
    expect(api.variables[0]?.key).not.toBe('CHANGED');
  });

  it('gives copied routes new ids and points them at the copied services', () => {
    const { graph, random, caddy } = productionStack();
    const result = created(addEnvironment(graph, spec(), random));
    const copy = named(graph, result.environmentId, 'caddy');
    if (copy.kind !== 'proxy') throw new Error('proxy expected');
    const original = first(caddy.routes);
    const route = first(copy.routes);
    expect(route.id).not.toBe(original.id);
    expect(route.targetId).toBe(named(graph, result.environmentId, 'api').id);
    expect({ ...route, id: '', targetId: '' }).toEqual({ ...original, id: '', targetId: '' });
  });

  it('keeps a route to a service outside the copied environment as it was', () => {
    const { graph, random, caddy } = productionStack();
    const other = created(addEnvironment(graph, spec({ name: 'qa', cloneFrom: null }), random));
    const outsider = {
      ...named(graph, PRODUCTION_ID, 'api'),
      id: 'outsider',
      environmentId: other.environmentId,
    };
    graph.nodes.push(outsider);
    first(caddy.routes).targetId = outsider.id;
    const result = created(addEnvironment(graph, spec(), random));
    const copy = named(graph, result.environmentId, 'caddy');
    if (copy.kind !== 'proxy') throw new Error('proxy expected');
    expect(first(copy.routes).targetId).toBe('outsider');
  });

  describe('placement', () => {
    it('none leaves the copies undeployed', () => {
      const { graph, random } = productionStack();
      const result = created(addEnvironment(graph, spec({ placement: 'none' }), random));
      expect(nodesIn(graph, result.environmentId).every((n) => n.placement === null)).toBe(true);
      expect(graph.hosts).toHaveLength(1);
    });

    it('same-servers copies the placement as it is', () => {
      const { graph, random, api, host } = productionStack();
      const result = created(addEnvironment(graph, spec({ placement: 'same-servers' }), random));
      const copy = named(graph, result.environmentId, 'api');
      expect(copy.placement).toEqual(api.placement);
      expect(copy.placement).not.toBe(api.placement);
      expect(graph.hosts).toEqual([host]);
    });

    it('same-servers makes the copies fight for the published ports', () => {
      const { graph, random } = productionStack();
      expect(publishConflicts(graph)).toEqual([]);
      created(addEnvironment(graph, spec({ placement: 'same-servers' }), random));
      expect(publishConflicts(graph).map((c) => c.message)).toEqual([
        'Bind for 0.0.0.0:80 failed: port is already allocated',
        'Bind for 0.0.0.0:443 failed: port is already allocated',
      ]);
    });

    it('new-servers clones each server once, with its own address, rules and Docker networks', () => {
      const { graph, random, host, api, caddy } = productionStack();
      host.cloudFirewall.inbound.push({
        id: 'rule-a',
        ports: { from: 443, to: 443 },
        protocol: 'tcp',
        source: '0.0.0.0/0',
        description: 'HTTPS',
      });
      const result = created(addEnvironment(graph, spec({ placement: 'new-servers' }), random));
      expect(graph.hosts).toHaveLength(2);
      const clone = first(graph.hosts.slice(1));
      expect(clone).toMatchObject({
        name: `${host.name}-staging`,
        provider: host.provider,
        region: host.region,
        size: host.size,
      });
      expect(clone.id).not.toBe(host.id);
      expect(clone.publicIp).not.toBeNull();
      expect(clone.publicIp).not.toBe(host.publicIp);
      expect(clone.cloudFirewall.inbound).toHaveLength(1);
      expect(clone.cloudFirewall.inbound[0]?.id).not.toBe('rule-a');
      expect(clone.dockerNetworks.map((n) => n.cidr)).toEqual(
        host.dockerNetworks.map((n) => n.cidr),
      );
      expect(clone.dockerNetworks[0]?.id).not.toBe(host.dockerNetworks[0]?.id);

      const apiCopy = named(graph, result.environmentId, 'api');
      expect(apiCopy.placement).toEqual({
        hostId: clone.id,
        dockerNetworkIds: [first(clone.dockerNetworks).id],
        publish: [],
        kubernetes: null,
      });
      expect(api.placement?.hostId).toBe(host.id);
      const caddyCopy = named(graph, result.environmentId, 'caddy');
      expect(caddyCopy.placement?.publish).toEqual(caddy.placement?.publish);
      expect(publishConflicts(graph)).toEqual([]);
      expect(parseProject(asProject(graph)).ok).toBe(true);
    });

    it('new-servers moves publications bound to the old public or private address', () => {
      const { graph, random, host, caddy, api } = productionStack();
      const network = createPrivateNetwork('vpc', 'hetzner', graph, random);
      addNetwork(graph, network);
      expect(attachHost(graph, host.id, network.id).ok).toBe(true);
      const privateIp = first(host.interfaces).ip;
      const publicIp = host.publicIp ?? '';
      caddy.placement?.publish.push({
        hostAddress: privateIp,
        hostPort: 8080,
        containerPort: 80,
        protocol: 'tcp',
      });
      api.placement?.publish.push(
        { hostAddress: publicIp, hostPort: 3000, containerPort: 3000, protocol: 'tcp' },
        { hostAddress: '127.0.0.1', hostPort: 9000, containerPort: 3000, protocol: 'tcp' },
      );
      const result = created(addEnvironment(graph, spec({ placement: 'new-servers' }), random));
      const clone = first(graph.hosts.slice(1));
      expect(clone.interfaces).toHaveLength(1);
      const newPrivateIp = first(clone.interfaces).ip;
      expect(newPrivateIp).not.toBe(privateIp);
      expect(first(clone.interfaces).networkId).toBe(network.id);
      expect(
        named(graph, result.environmentId, 'caddy').placement?.publish.map((p) => p.hostAddress),
      ).toEqual(['0.0.0.0', '0.0.0.0', newPrivateIp]);
      expect(
        named(graph, result.environmentId, 'api').placement?.publish.map((p) => p.hostAddress),
      ).toEqual([clone.publicIp, '127.0.0.1']);
      expect(parseProject(asProject(graph)).ok).toBe(true);
    });

    it('new-servers gives the clone a unique name when the obvious one is taken or too long', () => {
      const { graph, random, host } = productionStack();
      host.name = 'h'.repeat(60);
      const first1 = created(addEnvironment(graph, spec({ placement: 'new-servers' }), random));
      expect(graph.hosts.map((h) => h.name)).toEqual(['h'.repeat(60), `${'h'.repeat(60)}-2`]);
      expect(first1.environmentId).toBeTruthy();

      const second = productionStack();
      second.graph.hosts.push({ ...second.host, id: 'other', name: `${second.host.name}-staging` });
      created(addEnvironment(second.graph, spec({ placement: 'new-servers' }), second.random));
      expect(second.graph.hosts.map((h) => h.name)).toEqual([
        second.host.name,
        `${second.host.name}-staging`,
        `${second.host.name}-2`,
      ]);
    });

    it('new-servers leaves an undeployed service undeployed and adds no server for it', () => {
      const { graph, random, api } = productionStack();
      api.placement = null;
      const result = created(addEnvironment(graph, spec({ placement: 'new-servers' }), random));
      expect(named(graph, result.environmentId, 'api').placement).toBeNull();
      expect(graph.hosts).toHaveLength(2);
    });

    it('does not clone DNS records', () => {
      const { graph, random } = productionStack();
      graph.dnsZones.push({
        id: 'z',
        domain: 'example.com',
        provider: 'cloudflare',
        cloudflare: defaultCloudflareSettings(),
        records: [
          { id: 'r', name: 'api', type: 'A', value: '203.0.113.2', ttl: 1, proxied: false },
        ],
      });
      created(addEnvironment(graph, spec({ placement: 'new-servers' }), random));
      expect(graph.dnsZones[0]?.records).toHaveLength(1);
    });
  });
});

describe('renameEnvironment', () => {
  it('renames and validates', () => {
    const { graph, random } = productionStack();
    const { environmentId } = created(addEnvironment(graph, spec(), random));
    expect(renameEnvironment(graph, environmentId, 'qa')).toEqual({
      ok: true,
      message: 'Renamed staging to qa.',
    });
    expect(graph.environments.at(-1)?.name).toBe('qa');
    expect(renameEnvironment(graph, environmentId, 'production')).toEqual({
      ok: false,
      reason: 'Another environment is already named "production".',
    });
    expect(renameEnvironment(graph, environmentId, 'Bad')).toMatchObject({ ok: false });
    expect(renameEnvironment(graph, environmentId, 'qa')).toMatchObject({ ok: true });
    expect(renameEnvironment(graph, 'ghost', 'x')).toEqual({
      ok: false,
      reason: 'Environment not found.',
    });
  });
});

describe('removeEnvironment', () => {
  it('refuses to remove the last environment', () => {
    const { graph } = productionStack();
    expect(removeEnvironment(graph, PRODUCTION_ID)).toEqual({
      ok: false,
      reason: "The last environment can't be removed: a project needs at least one.",
    });
    expect(graph.environments).toHaveLength(1);
  });

  it('removes the environment with its services', () => {
    const { graph, random } = productionStack();
    const { environmentId } = created(addEnvironment(graph, spec(), random));
    expect(removeEnvironment(graph, environmentId)).toEqual({
      ok: true,
      message: 'Removed staging and its 3 services.',
    });
    expect(graph.environments.map((e) => e.name)).toEqual(['production']);
    expect(graph.nodes.map((n) => n.environmentId)).toEqual([
      PRODUCTION_ID,
      PRODUCTION_ID,
      PRODUCTION_ID,
    ]);
  });

  it("prunes other environments' routes that pointed at the removed services", () => {
    const { graph, random, caddy } = productionStack();
    const { environmentId } = created(addEnvironment(graph, spec({ cloneFrom: null }), random));
    const stagingApi = { ...named(graph, PRODUCTION_ID, 'api'), id: 'staging-api', environmentId };
    graph.nodes.push(stagingApi);
    caddy.routes.push({
      id: 'cross',
      host: 'stage.example.com',
      pathPrefix: '/',
      targetId: stagingApi.id,
      targetPort: 3000,
    });
    expect(removeEnvironment(graph, environmentId).ok).toBe(true);
    expect(caddy.routes.map((r) => r.id)).not.toContain('cross');
    expect(caddy.routes).toHaveLength(1);
    expect(parseProject(asProject(graph)).ok).toBe(true);
  });

  it('reports an unknown environment', () => {
    const { graph } = productionStack();
    expect(removeEnvironment(graph, 'ghost')).toEqual({
      ok: false,
      reason: 'Environment not found.',
    });
  });
});
