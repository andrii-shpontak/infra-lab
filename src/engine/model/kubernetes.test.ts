import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../counterRandom';
import {
  createEmptyProject,
  createKubernetesCluster,
  createNetworkPolicy,
  createNode,
} from '../graph/factories';
import { attachHost, placeService } from '../graph/topology';
import v5Clouds from './__fixtures__/v5-clouds.json';
import { parseProject } from './schema';
import type { LabProject } from './types';

describe('schema v6 migration', () => {
  it('keeps a real v5 export and adds the Kubernetes fields', () => {
    const result = parseProject(structuredClone(v5Clouds));
    if (!result.ok) throw new Error(result.error);
    const { project } = result;
    expect(project.schemaVersion).toBe(7);
    expect(project.graph.networkPolicies).toEqual([]);
    expect(project.layout).toEqual(v5Clouds.layout);
    expect(project.graph.nodes.map((node) => node.name)).toEqual(
      v5Clouds.graph.nodes.map((node) => node.name),
    );
    for (const host of project.graph.hosts) expect(host.kubernetes).toBeNull();
    for (const node of project.graph.nodes) {
      if (node.placement !== null) expect(node.placement.kubernetes).toBeNull();
    }
  });

  it('does not mutate its input', () => {
    const input = structuredClone(v5Clouds);
    const before = JSON.stringify(input);
    parseProject(input);
    expect(JSON.stringify(input)).toBe(before);
  });

  it('migrates a v1 file all the way', () => {
    const result = parseProject({
      schemaVersion: 1,
      id: 'x',
      name: 'x',
      createdAt: '',
      updatedAt: '',
      graph: { nodes: [] },
      layout: {},
    });
    expect(result.ok).toBe(true);
  });
});

describe('v6 Kubernetes invariants', () => {
  function clusterProject(): {
    project: LabProject;
    random: ReturnType<typeof createCounterRandom>;
  } {
    const random = createCounterRandom();
    const project = createEmptyProject('K8s', random, new Date('2026-01-01T00:00:00.000Z'));
    const cluster = createKubernetesCluster('k3s', project.graph, random);
    project.graph.hosts.push(cluster);
    const environmentId = project.graph.environments[0]?.id ?? '';
    const api = createNode({ kind: 'app' }, project.graph, random, environmentId);
    project.graph.nodes.push(api);
    expect(placeService(project.graph, api.id, cluster.id).ok).toBe(true);
    return { project, random };
  }
  const rejection = (project: LabProject): string => {
    const result = parseProject(structuredClone(project));
    if (result.ok) throw new Error('expected failure');
    return result.error;
  };
  const accepted = (project: LabProject): boolean => parseProject(structuredClone(project)).ok;

  it('accepts a cluster with a service placed on it', () => {
    expect(accepted(clusterProject().project)).toBe(true);
  });

  it('places a service on a cluster without publish or Docker networks', () => {
    const { project } = clusterProject();
    expect(project.graph.nodes[0]?.placement).toMatchObject({
      dockerNetworkIds: [],
      publish: [],
      kubernetes: { serviceType: 'ClusterIP', nodePort: null },
    });
  });

  it('rejects published ports and Docker networks on a cluster placement', () => {
    const { project } = clusterProject();
    const placement = project.graph.nodes[0]?.placement;
    if (placement == null) throw new Error('placed');
    placement.publish = [
      { hostAddress: '0.0.0.0', hostPort: 80, containerPort: 3000, protocol: 'tcp' },
    ];
    expect(rejection(project)).toContain('no published ports');
  });

  it('rejects a node port outside 30000-32767, on the wrong service type, or used twice', () => {
    const { project, random } = clusterProject();
    const placement = project.graph.nodes[0]?.placement;
    if (placement?.kubernetes == null) throw new Error('placed');
    placement.kubernetes = { serviceType: 'NodePort', nodePort: 8080 };
    expect(rejection(project)).toContain('30000-32767');
    placement.kubernetes = { serviceType: 'ClusterIP', nodePort: 30080 };
    expect(rejection(project)).toContain('only a NodePort service');
    placement.kubernetes = { serviceType: 'NodePort', nodePort: 30080 };
    expect(accepted(project)).toBe(true);

    const second = createNode(
      { kind: 'app' },
      project.graph,
      random,
      project.graph.environments[0]?.id ?? '',
    );
    project.graph.nodes.push(second);
    const host = project.graph.hosts[0];
    if (host === undefined) throw new Error('host');
    placeService(project.graph, second.id, host.id);
    if (second.placement?.kubernetes == null) throw new Error('placed');
    second.placement.kubernetes = { serviceType: 'NodePort', nodePort: 30080 };
    expect(rejection(project)).toContain('already used');
  });

  it('requires Service settings exactly on cluster placements', () => {
    const { project } = clusterProject();
    const placement = project.graph.nodes[0]?.placement;
    if (placement == null) throw new Error('placed');
    placement.kubernetes = null;
    expect(rejection(project)).toContain('needs its Service settings');
  });

  it('rejects Kubernetes settings on a plain server', () => {
    const { project } = clusterProject();
    const host = project.graph.hosts[0];
    if (host === undefined) throw new Error('host');
    host.kubernetes = null;
    expect(rejection(project)).toContain('only a cluster');
  });

  it('allows an Ingress only on a cluster', () => {
    const { project, random } = clusterProject();
    const environmentId = project.graph.environments[0]?.id ?? '';
    const ingress = createNode(
      { kind: 'proxy', engine: 'ingress' },
      project.graph,
      random,
      environmentId,
    );
    project.graph.nodes.push(ingress);
    const cluster = project.graph.hosts[0];
    if (cluster === undefined) throw new Error('host');
    expect(placeService(project.graph, ingress.id, cluster.id).ok).toBe(true);
    expect(accepted(project)).toBe(true);

    const server = {
      ...structuredClone(cluster),
      id: 'server',
      name: 'server',
      kind: 'server' as const,
      kubernetes: null,
      dockerNetworks: [{ id: 'dn', name: 'default', cidr: '172.18.0.0/16' }],
    };
    project.graph.hosts.push(server);
    expect(placeService(project.graph, ingress.id, server.id)).toMatchObject({ ok: false });
    ingress.placement = {
      hostId: server.id,
      dockerNetworkIds: ['dn'],
      publish: [],
      kubernetes: null,
    };
    expect(rejection(project)).toContain('Ingress is a Kubernetes resource');
  });

  it('requires a policy to name an existing environment', () => {
    const { project, random } = clusterProject();
    const policy = createNetworkPolicy(project.graph.environments[0]?.id ?? '', null, random);
    project.graph.networkPolicies.push(policy);
    expect(accepted(project)).toBe(true);
    policy.environmentId = 'nowhere';
    expect(rejection(project)).toContain('no environment');
  });

  it('rejects an empty node pool list and a cluster with Docker networks', () => {
    const { project } = clusterProject();
    const cluster = project.graph.hosts[0];
    if (cluster?.kubernetes == null) throw new Error('cluster');
    cluster.kubernetes.nodePools = [];
    expect(rejection(project)).toContain('needs a node pool');
    cluster.kubernetes = {
      ...cluster.kubernetes,
      nodePools: [{ id: 'p', name: 'p', count: 1, size: { cpu: 1, memoryMb: 1024 } }],
    };
    cluster.dockerNetworks = [{ id: 'd', name: 'default', cidr: '172.18.0.0/16' }];
    expect(rejection(project)).toContain('no Docker networks');
  });

  it('lets a cluster sit in a private network', () => {
    const { project } = clusterProject();
    const cluster = project.graph.hosts[0];
    if (cluster === undefined) throw new Error('cluster');
    project.graph.networks.push({
      id: 'net',
      name: 'lan',
      kind: 'wireguard',
      provider: null,
      cidr: '10.100.0.0/24',
      subnets: [],
      internetGateway: false,
      natGatewaySubnetIds: [],
    });
    expect(attachHost(project.graph, cluster.id, 'net').ok).toBe(true);
    expect(accepted(project)).toBe(true);
  });
});
