import {
  ingressControllerNamespace,
  isCluster,
  kubernetesAddresses,
  type Cluster,
} from '../graph/kubernetes';
import type { Environment, InfraNode, NetworkPolicy } from '../model/types';
import { columns, hex } from './format';
import { currentHost, failure, output, type TerminalContext, type TerminalResult } from './types';

type Kind = 'pods' | 'services' | 'ingress' | 'networkpolicy';

const KINDS: Record<string, Kind> = {
  pods: 'pods',
  pod: 'pods',
  po: 'pods',
  services: 'services',
  service: 'services',
  svc: 'services',
  ingress: 'ingress',
  ingresses: 'ingress',
  ing: 'ingress',
  networkpolicy: 'networkpolicy',
  networkpolicies: 'networkpolicy',
  netpol: 'networkpolicy',
};

const PREFIX: Record<Kind, string> = {
  pods: 'pod/',
  services: 'service/',
  ingress: 'ingress.networking.k8s.io/',
  networkpolicy: 'networkpolicy.networking.k8s.io/',
};

const isIngressResource = (node: InfraNode): boolean =>
  node.kind === 'proxy' && node.engine === 'ingress';

const label = (name: string): string => `app.kubernetes.io/name=${name}`;

function podNames(node: InfraNode): string[] {
  if (isIngressResource(node)) return [];
  if (node.kind === 'database') return [`${node.name}-0`];
  const count = node.kind === 'app' ? (node.autoscaling?.min ?? Math.max(1, node.replicas)) : 1;
  const set = hex(node.id, 10);
  return Array.from(
    { length: count },
    (_, index) => `${node.name}-${set}-${hex(`${node.id}:${String(index)}`, 5)}`,
  );
}

/** Same names the k8s generator gives the policies, so `kubectl get` matches the exported manifests. */
function policyNames(policies: NetworkPolicy[]): { name: string; policy: NetworkPolicy }[] {
  const taken = new Set<string>();
  return policies.map((policy) => {
    const base =
      policy.serviceName === null
        ? policy.ingress.length === 0
          ? 'default-deny-ingress'
          : 'allow-ingress'
        : `${policy.serviceName}-ingress`;
    let name = base;
    for (let n = 2; taken.has(name); n += 1) name = `${base}-${String(n)}`;
    taken.add(name);
    return { name, policy };
  });
}

interface Section {
  kind: Kind;
  names: string[];
  table: string[][];
}

function section(
  ctx: TerminalContext,
  cluster: Cluster,
  environment: Environment,
  kind: Kind,
): Section {
  const graph = ctx.project.graph;
  const nodes = graph.nodes.filter(
    (node) => node.environmentId === environment.id && node.placement?.hostId === cluster.id,
  );
  const addresses = kubernetesAddresses(graph);
  if (kind === 'pods') {
    const rows = nodes.flatMap((node) =>
      podNames(node).map((name) => [name, '1/1', 'Running', '0', '2d']),
    );
    return {
      kind,
      names: rows.map((row) => row[0] ?? ''),
      table: [['NAME', 'READY', 'STATUS', 'RESTARTS', 'AGE'], ...rows],
    };
  }
  if (kind === 'services') {
    const rows = nodes
      .filter((node) => !isIngressResource(node) && node.listen.length > 0)
      .map((node) => {
        const type = node.placement?.kubernetes?.serviceType ?? 'ClusterIP';
        const nodePort = addresses.nodePorts.get(node.id);
        const ports = node.listen
          .map((listen) =>
            nodePort === undefined
              ? `${String(listen.port)}/TCP`
              : `${String(listen.port)}:${String(nodePort)}/TCP`,
          )
          .join(',');
        return [
          node.name,
          type,
          addresses.clusterIps.get(node.id) ?? '<none>',
          addresses.loadBalancers.get(node.id) ?? '<none>',
          ports,
          '2d',
        ];
      });
    return {
      kind,
      names: rows.map((row) => row[0] ?? ''),
      table: [['NAME', 'TYPE', 'CLUSTER-IP', 'EXTERNAL-IP', 'PORT(S)', 'AGE'], ...rows],
    };
  }
  if (kind === 'ingress') {
    const rows = nodes.filter(isIngressResource).map((node) => {
      const hosts = [
        ...new Set(node.kind === 'proxy' ? node.routes.map((route) => route.host || '*') : []),
      ].join(',');
      const secure = node.kind === 'proxy' && node.tls !== 'off';
      return [
        node.name,
        cluster.kubernetes.ingressController === 'traefik' ? 'traefik' : 'nginx',
        hosts,
        cluster.publicIp ?? '',
        secure ? '80, 443' : '80',
        '2d',
      ];
    });
    return {
      kind,
      names: rows.map((row) => row[0] ?? ''),
      table: [['NAME', 'CLASS', 'HOSTS', 'ADDRESS', 'PORTS', 'AGE'], ...rows],
    };
  }
  const named = policyNames(
    graph.networkPolicies.filter((p) => p.environmentId === environment.id),
  );
  const rows = named.map(({ name, policy }) => [
    name,
    policy.serviceName === null ? '<none>' : label(policy.serviceName),
    '2d',
  ]);
  return {
    kind,
    names: rows.map((row) => row[0] ?? ''),
    table: [['NAME', 'POD-SELECTOR', 'AGE'], ...rows],
  };
}

function describePolicy(
  cluster: Cluster,
  environment: Environment,
  name: string,
  policy: NetworkPolicy,
): string {
  const controllerNamespace = ingressControllerNamespace(cluster);
  const lines = [
    `Name:         ${name}`,
    `Namespace:    ${environment.name}`,
    'Labels:       <none>',
    'Annotations:  <none>',
    'Spec:',
    policy.serviceName === null
      ? '  PodSelector:     <none> (Allowing the specific traffic to all pods in this namespace)'
      : `  PodSelector:     ${label(policy.serviceName)}`,
    '  Allowing ingress traffic:',
  ];
  if (policy.ingress.length === 0) {
    lines.push('    <none> (Selected pods are isolated for ingress connectivity)');
  }
  policy.ingress.forEach((rule, index) => {
    if (index > 0) lines.push('    ----------');
    if (rule.ports.length === 0) lines.push('    To Port: <any> (traffic allowed to all ports)');
    for (const port of rule.ports) lines.push(`    To Port: ${String(port)}/TCP`);
    lines.push('    From:');
    for (const service of rule.fromServices) lines.push(`      PodSelector: ${label(service)}`);
    if (rule.fromIngress) {
      lines.push(`      NamespaceSelector: kubernetes.io/metadata.name=${controllerNamespace}`);
    }
    if (rule.fromServices.length === 0 && !rule.fromIngress)
      lines.push('      PodSelector: <none>');
  });
  lines.push('  Not affecting egress traffic', '  Policy Types: Ingress');
  return lines.join('\n');
}

export function kubectl(ctx: TerminalContext, args: string[]): TerminalResult {
  const host = currentHost(ctx);
  if (!isCluster(host)) {
    return failure(
      'bash: kubectl: command not found',
      host === null
        ? 'Your laptop has no kubeconfig for a cluster of this project. Pick a Kubernetes cluster in the host list.'
        : `${host.name} is not a Kubernetes cluster, so it has no kubectl. Pick a cluster in the host list.`,
    );
  }
  const graph = ctx.project.graph;
  const words: string[] = [];
  let namespace: string | null = null;
  let all = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    if (arg === '-n' || arg === '--namespace') namespace = args[(index += 1)] ?? null;
    else if (arg.startsWith('--namespace=')) namespace = arg.slice('--namespace='.length);
    else if (arg === '-A' || arg === '--all-namespaces') all = true;
    else if (arg === '-o') index += 1;
    else if (!arg.startsWith('-')) words.push(arg);
  }
  const [verb, resource, ...rest] = words;
  if (verb !== 'get' && verb !== 'describe') {
    return failure(
      `error: unknown command "${verb ?? ''}" for "kubectl"`,
      'This terminal answers kubectl get pods,svc,ingress,networkpolicy and kubectl describe networkpolicy, with -n <environment>.',
    );
  }
  const kinds = (resource ?? '').split(',').map((word) => KINDS[word.toLowerCase()]);
  if (resource === undefined || kinds.some((kind) => kind === undefined)) {
    return failure(
      `error: the server doesn't have a resource type "${resource ?? ''}"`,
      'Supported resource types: pods, svc, ingress, networkpolicy (comma-separated for get).',
    );
  }
  const wanted = kinds.filter((kind): kind is Kind => kind !== undefined);
  const environments = all
    ? graph.environments
    : graph.environments.filter((environment) => environment.name === (namespace ?? 'default'));
  const shown = namespace ?? 'default';

  if (verb === 'describe') {
    if (wanted.length !== 1 || wanted[0] !== 'networkpolicy') {
      return failure(
        'error: only kubectl describe networkpolicy is supported',
        'describe is limited to network policies here: they are what decides which pods can talk.',
      );
    }
    const found = environments.flatMap((environment) =>
      policyNames(graph.networkPolicies.filter((p) => p.environmentId === environment.id))
        .filter(({ name }) => rest[0] === undefined || rest[0] === name)
        .map(({ name, policy }) => describePolicy(host, environment, name, policy)),
    );
    if (found.length > 0) return output(found.join('\n\n'));
    return failure(
      rest[0] === undefined
        ? `No resources found in ${shown} namespace.`
        : `Error from server (NotFound): networkpolicies.networking.k8s.io "${rest[0]}" not found`,
      environments.length === 0
        ? `There is no namespace "${shown}": namespaces here are the environments (${graph.environments.map((e) => e.name).join(', ')}). Add -n <environment>.`
        : `No network policy exists in ${shown}, so every pod there accepts traffic from every other pod (Kubernetes isolates nothing by default).`,
    );
  }

  const blocks: string[] = [];
  for (const environment of environments) {
    const sections = wanted
      .map((kind) => section(ctx, host, environment, kind))
      .filter((candidate) => candidate.names.length > 0);
    const prefixed = wanted.length > 1;
    for (const found of sections) {
      const table = found.table.map((row, index) => {
        const name =
          index === 0 || !prefixed ? (row[0] ?? '') : `${PREFIX[found.kind]}${row[0] ?? ''}`;
        const cells = [name, ...row.slice(1)];
        return all ? [index === 0 ? 'NAMESPACE' : environment.name, ...cells] : cells;
      });
      blocks.push(columns(table));
    }
  }
  if (blocks.length > 0) return output(blocks.join('\n\n'));
  return failure(
    all ? 'No resources found' : `No resources found in ${shown} namespace.`,
    environments.length === 0
      ? `There is no namespace "${shown}": namespaces here are the environments (${graph.environments.map((e) => e.name).join(', ')}). Add -n <environment>.`
      : `Nothing of that kind is deployed to ${shown} on ${host.name}: place a service on this cluster in that environment.`,
  );
}
