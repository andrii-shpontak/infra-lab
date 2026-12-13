import {
  ingressControllerNamespace,
  isCluster,
  kubernetesAddresses,
  type Cluster,
} from '../graph/kubernetes';
import type { Environment, InfraGraph, InfraNode, NetworkPolicy } from '../model/types';
import { containerState } from '../resources/state';
import {
  certificatesOf,
  certificateTable,
  challengeTable,
  clusterIssuerTable,
  describeCertificate,
  hasClusterIssuer,
} from './certManager';
import { columns, hash, hex } from './format';
import { containerLogs, splitTail } from './logs';
import { currentHost, failure, output, type TerminalContext, type TerminalResult } from './types';

type Kind =
  'pods' | 'services' | 'ingress' | 'networkpolicy' | 'clusterissuer' | 'certificate' | 'challenge';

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
  clusterissuer: 'clusterissuer',
  clusterissuers: 'clusterissuer',
  certificate: 'certificate',
  certificates: 'certificate',
  cert: 'certificate',
  certs: 'certificate',
  challenge: 'challenge',
  challenges: 'challenge',
};

const PREFIX: Record<Kind, string> = {
  pods: 'pod/',
  services: 'service/',
  ingress: 'ingress.networking.k8s.io/',
  networkpolicy: 'networkpolicy.networking.k8s.io/',
  clusterissuer: 'clusterissuer.cert-manager.io/',
  certificate: 'certificate.cert-manager.io/',
  challenge: 'challenge.acme.cert-manager.io/',
};

const CERT_MANAGER_KINDS: readonly (Kind | undefined)[] = [
  'clusterissuer',
  'certificate',
  'challenge',
];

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

/** A pod that keeps being killed shows a growing restart count with the time of the last one. */
const restartsOf = (podName: string): string =>
  `${String(4 + (hash(`${podName}:restarts`) % 12))} (${String(1 + (hash(`${podName}:ago`) % 4))}m ago)`;

function describePod(
  graph: InfraGraph,
  environment: Environment,
  node: InfraNode,
  name: string,
): string {
  const state = containerState(graph, node);
  const app = node.kind === 'app' ? node : null;
  const image =
    app === null
      ? node.kind === 'database'
        ? `${node.engine}:${node.version}`
        : node.name
      : app.source.type === 'image'
        ? app.source.image
        : `${environment.name}-${node.name}`;
  const lines = [
    `Name:             ${name}`,
    `Namespace:        ${environment.name}`,
    `Labels:           ${label(node.name)}`,
    'Status:           Running',
    'Containers:',
    `  ${node.name}:`,
    `    Image:          ${image}`,
  ];
  if (state.status === 'restarting') {
    const oom = state.reason !== 'disk-full';
    lines.push(
      '    State:          Waiting',
      '      Reason:       CrashLoopBackOff',
      '    Last State:     Terminated',
      `      Reason:       ${oom ? 'OOMKilled' : 'Error'}`,
      `      Exit Code:    ${String(state.exitCode)}`,
      '    Ready:          False',
      `    Restart Count:  ${restartsOf(name).split(' ')[0] ?? '1'}`,
    );
  } else {
    lines.push('    State:          Running', '    Ready:          True', '    Restart Count:  0');
  }
  if (app !== null) {
    const limits = [
      `      cpu:     ${String(Math.round(app.resources.cpu * 1000))}m`,
      `      memory:  ${String(app.resources.memoryMb)}Mi`,
    ];
    lines.push('    Limits:', ...limits, '    Requests:', ...limits);
  }
  lines.push('Events:');
  lines.push(
    state.status === 'restarting'
      ? '  Type     Reason   Age                From     Message\n  Warning  BackOff  2m (x12 over 6m)   kubelet  Back-off restarting failed container'
      : '  <none>',
  );
  return lines.join('\n');
}

type NamespacedKind = Exclude<Kind, 'clusterissuer'>;

interface Section {
  kind: NamespacedKind;
  names: string[];
  table: string[][];
}

function section(
  ctx: TerminalContext,
  cluster: Cluster,
  environment: Environment,
  kind: NamespacedKind,
): Section {
  const graph = ctx.project.graph;
  const nodes = graph.nodes.filter(
    (node) => node.environmentId === environment.id && node.placement?.hostId === cluster.id,
  );
  const addresses = kubernetesAddresses(graph);
  if (kind === 'pods') {
    const rows = nodes.flatMap((node) => {
      const crashing = containerState(graph, node).status === 'restarting';
      return podNames(node).map((name) =>
        crashing
          ? [name, '0/1', 'CrashLoopBackOff', restartsOf(name), '2d']
          : [name, '1/1', 'Running', '0', '2d'],
      );
    });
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
  if (kind === 'certificate' || kind === 'challenge') {
    const certificates = certificatesOf(graph, cluster, environment);
    const table =
      kind === 'certificate' ? certificateTable(certificates) : challengeTable(certificates);
    return { kind, names: table.slice(1).map((row) => row[0] ?? ''), table };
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

function kubectlLogs(
  ctx: TerminalContext,
  cluster: Cluster,
  name: string | undefined,
  namespace: string,
  tail: number | null,
): TerminalResult {
  const graph = ctx.project.graph;
  const environment = graph.environments.find((candidate) => candidate.name === namespace);
  if (name === undefined) {
    return failure(
      "error: expected 'logs [-f] [-p] (POD | TYPE/NAME) [-c CONTAINER]'.",
      'Give a pod name from kubectl get pods, or deploy/<name>.',
    );
  }
  const nodes =
    environment === undefined
      ? []
      : graph.nodes.filter(
          (node) =>
            node.environmentId === environment.id &&
            node.placement?.hostId === cluster.id &&
            !isIngressResource(node),
        );
  const bare = name.replace(/^(pod|po|pods)\//, '');
  const deployment = /^(deploy|deployment|deployments|sts|statefulset)\/(.+)$/.exec(name)?.[2];
  const node = nodes.find((candidate) =>
    deployment === undefined ? podNames(candidate).includes(bare) : candidate.name === deployment,
  );
  if (node === undefined) {
    return failure(
      `Error from server (NotFound): pods "${name}" not found`,
      environment === undefined
        ? `There is no namespace "${namespace}": namespaces here are the environments (${graph.environments.map((e) => e.name).join(', ')}). Add -n <environment>.`
        : `No such pod in ${namespace}. kubectl get pods -n ${namespace} lists the names; deploy/<name> picks one of a deployment's pods.`,
    );
  }
  const lines = containerLogs(graph, node, { simEvents: ctx.simEvents ?? null });
  return output((tail === null ? lines : lines.slice(Math.max(0, lines.length - tail))).join('\n'));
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
  const { tail, rest: kubectlArgs } = splitTail(args, false);
  const words: string[] = [];
  let namespace: string | null = null;
  let all = false;
  for (let index = 0; index < kubectlArgs.length; index += 1) {
    const arg = kubectlArgs[index] ?? '';
    if (arg === '-n' || arg === '--namespace') namespace = kubectlArgs[(index += 1)] ?? null;
    else if (arg.startsWith('--namespace=')) namespace = arg.slice('--namespace='.length);
    else if (arg === '-A' || arg === '--all-namespaces') all = true;
    else if (arg === '-o') index += 1;
    else if (!arg.startsWith('-')) words.push(arg);
  }
  const [verb, resource, ...rest] = words;
  if (verb === 'logs') return kubectlLogs(ctx, host, resource, namespace ?? 'default', tail);
  if (verb !== 'get' && verb !== 'describe') {
    return failure(
      `error: unknown command "${verb ?? ''}" for "kubectl"`,
      'This terminal answers kubectl get pods,svc,ingress,networkpolicy, kubectl describe pod|networkpolicy and kubectl logs <pod|deploy/name>, with -n <environment>.',
    );
  }
  const kinds = (resource ?? '').split(',').map((word) => KINDS[word.toLowerCase()]);
  if (resource === undefined || kinds.some((kind) => kind === undefined)) {
    return failure(
      `error: the server doesn't have a resource type "${resource ?? ''}"`,
      'Supported resource types: pods, svc, ingress, networkpolicy, and with cert-manager clusterissuer, certificate, challenges (comma-separated for get).',
    );
  }
  const wanted = kinds.filter((kind): kind is Kind => kind !== undefined);
  if (!host.kubernetes.certManager && kinds.some((kind) => CERT_MANAGER_KINDS.includes(kind))) {
    const missing = resource
      .split(',')
      .find((word) => CERT_MANAGER_KINDS.includes(KINDS[word.toLowerCase()]));
    return failure(
      `error: the server doesn't have a resource type "${missing ?? resource}"`,
      `${host.name} has no cert-manager, so its API has no ClusterIssuer, Certificate or Challenge types. Install cert-manager (turn it on in the cluster settings); it is what turns an Ingress's tls section into a certificate.`,
    );
  }
  const environments = all
    ? graph.environments
    : graph.environments.filter((environment) => environment.name === (namespace ?? 'default'));
  const shown = namespace ?? 'default';

  if (verb === 'describe') {
    if (wanted.length === 1 && wanted[0] === 'pods') {
      const pods = environments.flatMap((environment) =>
        graph.nodes
          .filter(
            (node) =>
              node.environmentId === environment.id &&
              node.placement?.hostId === host.id &&
              !isIngressResource(node),
          )
          .flatMap((node) =>
            podNames(node)
              .filter((name) => rest[0] === undefined || rest[0] === name || rest[0] === node.name)
              .map((name) => describePod(graph, environment, node, name)),
          ),
      );
      if (pods.length > 0) return output(pods.join('\n\n'));
      return failure(
        rest[0] === undefined
          ? `No resources found in ${shown} namespace.`
          : `Error from server (NotFound): pods "${rest[0]}" not found`,
        environments.length === 0
          ? `There is no namespace "${shown}": namespaces here are the environments (${graph.environments.map((e) => e.name).join(', ')}). Add -n <environment>.`
          : `No such pod in ${shown}. kubectl get pods -n ${shown} lists the names.`,
      );
    }
    if (wanted.length === 1 && wanted[0] === 'certificate') {
      const found = environments.flatMap((environment) =>
        certificatesOf(graph, host, environment)
          .filter(({ name }) => rest[0] === undefined || rest[0] === name)
          .map((certificate) => describeCertificate(environment, certificate)),
      );
      if (found.length > 0) return output(found.join('\n\n'));
      return failure(
        rest[0] === undefined
          ? `No resources found in ${shown} namespace.`
          : `Error from server (NotFound): certificates.cert-manager.io "${rest[0]}" not found`,
        environments.length === 0
          ? `There is no namespace "${shown}": namespaces here are the environments (${graph.environments.map((e) => e.name).join(', ')}). Add -n <environment>.`
          : `A Certificate is named <ingress>-tls after the TLS secret of an Ingress with automatic TLS. kubectl get certificates -n ${shown} lists them.`,
      );
    }
    if (wanted.length !== 1 || wanted[0] !== 'networkpolicy') {
      return failure(
        'error: only kubectl describe pod, networkpolicy and certificate are supported',
        'describe is limited to pods (why they restart), network policies (which pods can talk) and certificates (why one is not issued) here.',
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
  if (wanted.includes('clusterissuer')) {
    if (hasClusterIssuer(graph, host)) blocks.push(columns(clusterIssuerTable()));
    else if (wanted.length === 1) {
      return failure(
        'No resources found',
        'cert-manager is installed, but no ClusterIssuer exists: create one named letsencrypt (kubectl apply -f k8s/cluster/) for the Ingresses that ask for it.',
      );
    }
  }
  for (const environment of environments) {
    const sections = wanted
      .filter((kind): kind is NamespacedKind => kind !== 'clusterissuer')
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
