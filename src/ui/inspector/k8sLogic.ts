import type {
  AppNode,
  InfraGraph,
  InfraNode,
  KubernetesCluster,
  KubernetesCni,
  KubernetesServiceType,
  NetworkPolicy,
} from '../../engine';

export type HpaReadiness = 'no-metrics' | 'no-requests' | 'active';

export const HPA_TEXT: Record<HpaReadiness, string> = {
  'no-metrics': 'HPA needs metrics-server',
  'no-requests': 'HPA needs a CPU request',
  active: 'HPA active',
};

/** Metrics come first: without them the missing CPU request is not the thing blocking the autoscaler. */
export function hpaReadiness(
  cluster: { kubernetes: Pick<KubernetesCluster, 'metricsServer'> },
  node: Pick<AppNode, 'resources'>,
): HpaReadiness {
  if (!cluster.kubernetes.metricsServer) return 'no-metrics';
  if (node.resources.cpu <= 0) return 'no-requests';
  return 'active';
}

export const SERVICE_TYPE_INFO: readonly {
  value: KubernetesServiceType;
  label: string;
  explanation: string;
}[] = [
  {
    value: 'ClusterIP',
    label: 'ClusterIP',
    explanation: 'Reachable only from inside the cluster, by its kube-dns name.',
  },
  {
    value: 'NodePort',
    label: 'NodePort',
    explanation:
      'Also opens one port (30000-32767) on every node; the node firewall must allow it.',
  },
  {
    value: 'LoadBalancer',
    label: 'LoadBalancer',
    explanation: 'Also gets an external IP from the cloud load balancer.',
  },
];

export const CNI_INFO: readonly { value: KubernetesCni; explanation: string }[] = [
  { value: 'calico', explanation: 'Enforces NetworkPolicy.' },
  { value: 'cilium', explanation: 'Enforces NetworkPolicy (eBPF based).' },
  { value: 'flannel', explanation: 'Plain pod networking: ignores NetworkPolicy.' },
];

export const INGRESS_CONTROLLERS: readonly {
  value: KubernetesCluster['ingressController'];
  label: string;
}[] = [
  { value: null, label: 'None' },
  { value: 'ingress-nginx', label: 'ingress-nginx' },
  { value: 'traefik', label: 'traefik' },
];

/** `null` on a comma list that is not made of valid ports. */
export function parsePortList(raw: string): number[] | null {
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  const ports: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const port = Number(part);
    if (port < 1 || port > 65535) return null;
    if (!ports.includes(port)) ports.push(port);
  }
  return ports;
}

export const formatPortList = (ports: readonly number[]): string => ports.join(', ');

/** Replicas of every workload dealt out to the nodes in turn, the way the scheduler spreads one workload. */
export function spreadPods<T>(
  workloads: readonly { key: T; pods: number }[],
  nodeCount: number,
): T[][] {
  const nodes: T[][] = Array.from({ length: Math.max(nodeCount, 0) }, () => []);
  if (nodes.length === 0) return nodes;
  let next = 0;
  for (const workload of workloads) {
    for (let replica = 0; replica < workload.pods; replica += 1) {
      nodes[next % nodes.length]?.push(workload.key);
      next += 1;
    }
  }
  return nodes;
}

/** A database is a single StatefulSet replica. */
export const podCount = (node: InfraNode): number => (node.kind === 'app' ? node.replicas : 1);

export interface PolicyLine {
  from: string;
  to: string;
  ports: number[];
}

export interface PolicyOverlay {
  /** Service-to-service allow rules of explicit policies. */
  lines: PolicyLine[];
  /** Services that a policy with no rules (default deny) selects, by name. */
  denied: Set<string>;
  /** Services that accept traffic from the ingress controller. */
  fromIngress: Set<string>;
}

/** What the policies of one namespace draw on the topology; flannel still shows them, the trace is what warns. */
export function policyOverlay(
  graph: InfraGraph,
  environmentId: string,
  serviceNames: readonly string[],
): PolicyOverlay {
  const overlay: PolicyOverlay = { lines: [], denied: new Set(), fromIngress: new Set() };
  const policies: NetworkPolicy[] = graph.networkPolicies.filter(
    (policy) => policy.environmentId === environmentId,
  );
  for (const policy of policies) {
    const selected = policy.serviceName === null ? serviceNames : [policy.serviceName];
    for (const target of selected) {
      if (policy.ingress.length === 0) overlay.denied.add(target);
      for (const rule of policy.ingress) {
        if (rule.fromIngress) overlay.fromIngress.add(target);
        for (const from of rule.fromServices.length === 0 && !rule.fromIngress
          ? serviceNames
          : rule.fromServices) {
          if (from !== target) overlay.lines.push({ from, to: target, ports: rule.ports });
        }
      }
    }
  }
  return overlay;
}

/** A name that is not taken yet: `pool-2`, `pool-3`, ... */
export function nextPoolName(taken: readonly string[]): string {
  for (let n = taken.length + 1; ; n += 1) {
    const name = `pool-${String(n)}`;
    if (!taken.includes(name)) return name;
  }
}
