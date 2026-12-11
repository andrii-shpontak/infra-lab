import {
  clusterOf,
  isCluster,
  kubernetesAddresses,
  policiesSelecting,
  type Cluster,
} from '../graph/kubernetes';
import type {
  Host,
  InfraGraph,
  InfraNode,
  NetworkInterface,
  NetworkPolicy,
  NetworkPolicyRule,
  ProxyNode,
} from '../model/types';
import { K8S_DOCS } from '../net/docs';
import { outboundToInternet } from './aws';
import { checkCloudFirewall } from './cloudFirewall';
import {
  addHop,
  block,
  hostAt,
  serviceAt,
  symptom,
  type Client,
  type Origin,
  type Run,
} from './run';
import type { TargetScheme, TraceOutcome } from './types';
import { bestRoute, container, enterProxy } from './upstream';

/** Who opens the connection to a pod; decides which NetworkPolicy rules can match. */
export type PodSource =
  { kind: 'pod'; node: InfraNode } | { kind: 'ingress' } | { kind: 'outside'; label: string };

/** An Ingress is a rule set, not a pod: its requests come from the ingress controller. */
const podSourceOf = (node: InfraNode): PodSource =>
  node.kind === 'proxy' && node.engine === 'ingress' ? { kind: 'ingress' } : { kind: 'pod', node };

const environmentName = (graph: InfraGraph, id: string): string =>
  graph.environments.find((environment) => environment.id === id)?.name ?? id;

/**
 * What a firewall sees when a request comes from `sender` over a private network: for a cluster
 * any node can carry the pod, so every node address has to be allowed, not just one.
 */
export function senderOrigin(graph: InfraGraph, sender: Host, iface: NetworkInterface): Origin {
  const securityGroup = sender.provider === 'aws' ? sender.name : null;
  if (isCluster(sender)) {
    const addresses = (kubernetesAddresses(graph).nodes.get(sender.id) ?? []).flatMap((node) =>
      node.privateIface?.networkId === iface.networkId ? [node.privateIface.ip] : [],
    );
    const ranges = addresses.length === 0 ? [`${iface.ip}/32`] : addresses.map((ip) => `${ip}/32`);
    return {
      ranges,
      label: `${sender.name} nodes (${addresses.join(', ') || iface.ip})`,
      cidrText: ranges.join(', '),
      cloudflare: false,
      securityGroup,
      host: sender,
    };
  }
  return {
    ranges: [`${iface.ip}/32`],
    label: `${sender.name} (${iface.ip})`,
    cidrText: `${iface.ip}/32`,
    cloudflare: false,
    securityGroup,
    host: sender,
  };
}

/** Pods leave a cluster through the public address of whichever node runs them. */
export function clusterEgressOrigin(graph: InfraGraph, host: Cluster): Origin {
  const addresses = (kubernetesAddresses(graph).nodes.get(host.id) ?? []).flatMap((node) =>
    node.publicIp === null ? [] : [node.publicIp],
  );
  return {
    ranges: addresses.length === 0 ? ['0.0.0.0/0'] : addresses.map((ip) => `${ip}/32`),
    label:
      addresses.length === 0
        ? 'the whole internet'
        : `${host.name} nodes (${addresses.join(', ')})`,
    cidrText: addresses.length === 0 ? '0.0.0.0/0' : addresses.map((ip) => `${ip}/32`).join(', '),
    cloudflare: false,
    securityGroup: null,
    host,
  };
}

function ruleAllows(
  rule: NetworkPolicyRule,
  source: PodSource,
  sameNamespace: boolean,
  port: number,
): boolean {
  if (rule.ports.length > 0 && !rule.ports.includes(port)) return false;
  if (source.kind === 'ingress') return rule.fromIngress;
  if (source.kind === 'outside' || !sameNamespace) return false;
  if (rule.fromServices.length > 0) return rule.fromServices.includes(source.node.name);
  // `from: podSelector: {}` means every pod of the namespace; a rule that names only the ingress controller means just that.
  return !rule.fromIngress;
}

const policyLabel = (policy: NetworkPolicy): string =>
  policy.serviceName === null ? 'default deny (every pod)' : `policy for ${policy.serviceName}`;

function sourceLabel(run: Run, source: PodSource): string {
  if (source.kind === 'ingress') return 'the ingress controller';
  if (source.kind === 'outside') return source.label;
  return `${source.node.name} (namespace ${environmentName(run.graph, source.node.environmentId)})`;
}

/** Step: the NetworkPolicy layer in front of a pod. Returns an outcome only when the pod drops the packet. */
function networkPolicy(
  run: Run,
  cluster: Cluster,
  target: InfraNode,
  port: number,
  source: PodSource,
): TraceOutcome | null {
  const namespace = environmentName(run.graph, target.environmentId);
  const selecting = policiesSelecting(run.graph, target.environmentId, target.name);
  const at = serviceAt(target);
  if (selecting.length === 0) {
    addHop(
      run,
      'network-policy',
      'pass',
      `No NetworkPolicy selects ${target.name} in ${namespace}: it accepts traffic from everyone`,
      'Kubernetes isolates nothing by default. Every pod can reach every other pod, in every namespace, until a NetworkPolicy selects the pod; from then on only what a rule allows gets in.',
      { at, docsUrl: K8S_DOCS.networkPolicy },
    );
    return null;
  }
  if (cluster.kubernetes.cni === 'flannel') {
    addHop(
      run,
      'network-policy',
      'warn',
      `${String(selecting.length)} NetworkPolicy object(s) select ${target.name}, but flannel ignores them`,
      'Flannel only provides pod networking. The API server accepts and stores NetworkPolicy objects, but nothing enforces them, so traffic flows as if they did not exist and nothing reports an error.',
      {
        at: hostAt(cluster),
        fix: `Switch ${cluster.name} to a CNI that enforces policies (Calico or Cilium).`,
        docsUrl: K8S_DOCS.networkPlugins,
      },
    );
    return null;
  }
  const sameNamespace = source.kind === 'pod' && source.node.environmentId === target.environmentId;
  const allowing = selecting.find((policy) =>
    policy.ingress.some((rule) => ruleAllows(rule, source, sameNamespace, port)),
  );
  if (allowing !== undefined) {
    addHop(
      run,
      'network-policy',
      'pass',
      `NetworkPolicy (${policyLabel(allowing)}) allows ${sourceLabel(run, source)} to ${target.name}:${String(port)}`,
      `${target.name} is selected by a policy, so it drops everything its rules do not allow. One rule matches this source and port.`,
      { at, docsUrl: K8S_DOCS.networkPolicy },
    );
    return null;
  }
  const crossNamespace = source.kind === 'pod' && !sameNamespace;
  const hint =
    source.kind === 'outside'
      ? ' A rule for traffic from outside the cluster needs an ipBlock, which the lab does not model; put an Ingress in front instead.'
      : crossNamespace
        ? ' The rules of this lab match pods of the same namespace only.'
        : '';
  return block(
    run,
    'network-policy',
    `NetworkPolicy drops ${sourceLabel(run, source)} → ${target.name}:${String(port)}`,
    `${target.name} is selected by ${selecting.map(policyLabel).join(', ')}, and no rule allows this source on port ${String(port)}. The pod drops the packets without an answer, so the client waits until it times out.${hint}`,
    {
      at,
      fix:
        source.kind === 'ingress'
          ? `Add a rule to the policy of ${target.name} that allows the ingress controller on port ${String(port)}.`
          : source.kind === 'pod' && sameNamespace
            ? `Add a rule to the policy of ${target.name} that allows ${source.node.name} on port ${String(port)}, or remove the policy if the traffic is meant to flow.`
            : `Allow the traffic with a rule on ${target.name}, or reach it through an Ingress.`,
      docsUrl: K8S_DOCS.networkPolicy,
      symptom: symptom(run, 'timeout', run.target.host),
    },
  );
}

/** The Service in front of the pods, their readiness, the NetworkPolicy, then the pod itself. */
export function toPods(
  run: Run,
  cluster: Cluster,
  target: InfraNode,
  port: number,
  source: PodSource,
  scheme: TargetScheme,
): TraceOutcome {
  const at = serviceAt(target);
  const addresses = kubernetesAddresses(run.graph);
  const clusterIp = addresses.clusterIps.get(target.id) ?? target.name;
  const serviceType = target.placement?.kubernetes?.serviceType ?? 'ClusterIP';
  const probe = target.kind === 'app' ? target.healthcheck : null;
  const main = target.listen[0];
  const ready = probe === null || (main !== undefined && main.address !== '127.0.0.1');
  const replicas = target.kind === 'app' ? target.replicas : 1;

  if (!ready) {
    const why =
      main === undefined
        ? `${target.name} listens on no port, so the probe has nothing to call`
        : `${target.name} listens on 127.0.0.1:${String(main.port)}, but the kubelet probes the pod's own IP`;
    return block(
      run,
      'k8s-service',
      `Service ${target.name} has no ready pods`,
      `The readinessProbe (GET ${probe.path}) fails: ${why}. A pod that is not Ready is removed from the Service's endpoints, so no traffic reaches it, however healthy the process looks. (A livenessProbe, in contrast, restarts the container.)`,
      {
        at,
        fix: `Make ${target.name} listen on 0.0.0.0 and answer ${probe.path}, or fix the healthcheck path.`,
        docsUrl: K8S_DOCS.probes,
        symptom: symptom(run, 'refused', clusterIp),
      },
    );
  }

  addHop(
    run,
    'k8s-service',
    'pass',
    `Service ${target.name} (${serviceType}) ${clusterIp}:${String(port)} → ${String(replicas)} ready pod(s)`,
    `Pod addresses change every time a pod is recreated, so nothing connects to a pod directly: the Service keeps one stable virtual IP and a kube-dns name and balances across the pods that are Ready.${probe === null ? '' : ` ${target.name} is Ready once its readinessProbe (GET ${probe.path} every ${String(probe.intervalSec)} s) passes.`}`,
    { at, docsUrl: K8S_DOCS.service },
  );
  if (target.kind === 'app' && probe === null) {
    addHop(
      run,
      'k8s-service',
      'warn',
      `${target.name} has no readinessProbe`,
      'Without a probe a pod counts as Ready the moment its container starts, so a rollout or a restart sends traffic to an app that is still booting.',
      {
        at,
        fix: `Set a healthcheck path on ${target.name}: it becomes the readinessProbe and the livenessProbe.`,
        docsUrl: K8S_DOCS.probes,
      },
    );
  }

  const dropped = networkPolicy(run, cluster, target, port, source);
  if (dropped !== null) return dropped;
  return container(run, target, port, { via: 'k8s', scheme, ip: clusterIp });
}

interface ServiceName {
  service: string;
  namespace: string | null;
}

/** `api`, `api.staging`, `api.staging.svc`, `api.staging.svc.cluster.local`. */
function parseServiceName(name: string): ServiceName | null {
  const [service, namespace, ...rest] = name.split('.');
  if (service === undefined || service === '') return null;
  if (namespace === undefined) return { service, namespace: null };
  const tail = rest.join('.');
  return tail === '' || tail === 'svc' || tail === 'svc.cluster.local'
    ? { service, namespace }
    : null;
}

/** A pod resolves a name through kube-dns. `null` means kube-dns has nothing to do with the name. */
export function kubeDns(
  run: Run,
  client: InfraNode,
  name: string,
  port: number,
  scheme: TargetScheme,
): TraceOutcome | null {
  const cluster = clusterOf(run.graph, client);
  const parsed = parseServiceName(name);
  if (cluster === null || parsed === null) return null;
  const { graph } = run;
  const ownNamespace = environmentName(graph, client.environmentId);
  const namespace = parsed.namespace ?? ownNamespace;
  const environment = graph.environments.find((candidate) => candidate.name === namespace);
  const target =
    environment === undefined
      ? undefined
      : graph.nodes.find(
          (node) => node.environmentId === environment.id && node.name === parsed.service,
        );

  if (target === undefined) {
    const elsewhere =
      parsed.namespace === null
        ? graph.nodes.find(
            (node) => node.name === parsed.service && clusterOf(graph, node) !== null,
          )
        : undefined;
    if (elsewhere === undefined) return null;
    const other = environmentName(graph, elsewhere.environmentId);
    return block(
      run,
      'k8s-service',
      `kube-dns can't resolve ${name} in namespace ${ownNamespace}`,
      `A short name is searched only in the pod's own namespace (${name}.${ownNamespace}.svc.cluster.local). A Service named ${parsed.service} exists in namespace ${other}, but that is a different name.`,
      {
        at: serviceAt(elsewhere),
        fix: `Use ${parsed.service}.${other} (or the full ${parsed.service}.${other}.svc.cluster.local).`,
        docsUrl: K8S_DOCS.dns,
        symptom: symptom(run, 'dns'),
      },
    );
  }
  const targetCluster = clusterOf(graph, target);
  if (targetCluster === null || targetCluster.id !== cluster.id) {
    const host = graph.hosts.find((candidate) => candidate.id === target.placement?.hostId);
    return block(
      run,
      'k8s-service',
      `kube-dns has no Service ${parsed.service} in ${namespace}`,
      host === undefined
        ? `${target.name} is not deployed, so no Service exists for it.`
        : `${target.name} runs on ${host.name}, outside ${cluster.name}. kube-dns only knows the Services of its own cluster, so the service name means nothing to a pod.`,
      {
        at: serviceAt(target),
        fix:
          host === undefined
            ? `Place ${target.name} on ${cluster.name}.`
            : `Connect by an address that works from the cluster: ${host.endpoint ?? `${host.name}'s private IP`}.`,
        docsUrl: K8S_DOCS.dns,
        symptom: symptom(run, 'dns'),
      },
    );
  }

  const clusterIp = kubernetesAddresses(graph).clusterIps.get(target.id) ?? target.name;
  const fqdn = `${target.name}.${namespace}.svc.cluster.local`;
  if (target.environmentId === client.environmentId) {
    addHop(
      run,
      'k8s-service',
      'pass',
      `kube-dns: ${name} → ${fqdn} (${clusterIp})`,
      `The pod's resolv.conf searches ${ownNamespace}.svc.cluster.local first, so the short name ${parsed.service} finds the Service of its own namespace. Docker DNS is scoped by network, kube-dns by namespace.`,
      { at: serviceAt(target), docsUrl: K8S_DOCS.dns },
    );
  } else {
    addHop(
      run,
      'k8s-service',
      'pass',
      `kube-dns: ${name} → ${fqdn} (${clusterIp}), from another namespace`,
      `${client.name} is in ${ownNamespace} and ${target.name} in ${namespace}. The qualified name resolves from any namespace: a namespace is a naming scope, not a network boundary. Unlike Docker networks, nothing isolates namespaces by default; only a NetworkPolicy does.`,
      {
        at: serviceAt(target),
        fix: `To keep ${ownNamespace} out of ${namespace}, add a default-deny NetworkPolicy in ${namespace}.`,
        docsUrl: K8S_DOCS.namespaces,
      },
    );
  }
  return toPods(run, cluster, target, port, podSourceOf(client), scheme);
}

/** A pod (or a proxy in a pod) calls another service by name and one of the two is not in the cluster. */
export function k8sConnect(
  run: Run,
  from: InfraNode,
  to: InfraNode,
  port: number,
  scheme: TargetScheme,
): TraceOutcome {
  const fromCluster = clusterOf(run.graph, from);
  const toCluster = clusterOf(run.graph, to);
  const at = serviceAt(to);
  if (toCluster === null) {
    return block(
      run,
      'k8s-service',
      `kube-dns has no Service ${to.name} for ${from.name}`,
      `${to.name} does not run in the cluster. A pod resolves names through kube-dns, which knows only the Services of the cluster.`,
      {
        at,
        fix: `Connect to ${to.name} by an address reachable from the cluster nodes.`,
        docsUrl: K8S_DOCS.dns,
        symptom: symptom(run, 'dns'),
      },
    );
  }
  if (fromCluster === null) {
    return block(
      run,
      'docker-dns',
      `Docker DNS can't see ${to.name} from ${from.name}`,
      `${to.name} is a pod in the cluster ${toCluster.name}, not a container on a Docker network. A client outside the cluster reaches it only through a Service of type NodePort or LoadBalancer, or through an Ingress.`,
      {
        at,
        fix: `Expose ${to.name} with a NodePort or LoadBalancer Service, or route to it through an Ingress.`,
        docsUrl: K8S_DOCS.service,
        symptom: symptom(run, 'dns'),
      },
    );
  }
  if (fromCluster.id !== toCluster.id) {
    return block(
      run,
      'k8s-service',
      `${to.name} is in another cluster`,
      `${from.name} runs in ${fromCluster.name} and ${to.name} in ${toCluster.name}. Service names and ClusterIPs exist only inside one cluster.`,
      {
        at,
        fix: `Expose ${to.name} with a LoadBalancer Service or an Ingress and use that address.`,
        docsUrl: K8S_DOCS.service,
        symptom: symptom(run, 'dns'),
      },
    );
  }
  return toPods(run, toCluster, to, port, podSourceOf(from), scheme);
}

/** An Ingress hands the request to a Service of its own namespace. */
export function ingressUpstream(
  run: Run,
  ingress: ProxyNode,
  to: InfraNode,
  port: number,
): TraceOutcome {
  const cluster = clusterOf(run.graph, ingress);
  const at = serviceAt(ingress);
  if (cluster === null) {
    return block(
      run,
      'ingress',
      `${ingress.name} is not on a cluster`,
      'An Ingress is a Kubernetes resource.',
      {
        at,
        symptom: symptom(run, 'reset'),
      },
    );
  }
  if (to.environmentId !== ingress.environmentId) {
    return block(
      run,
      'ingress',
      `${ingress.name} can't route to ${to.name} in another namespace`,
      `An Ingress backend is a Service name, and a name is looked up in the Ingress's own namespace (${environmentName(run.graph, ingress.environmentId)}). ${to.name} lives in ${environmentName(run.graph, to.environmentId)}.`,
      {
        at,
        fix: `Create an Ingress in ${environmentName(run.graph, to.environmentId)} for ${to.name}.`,
        docsUrl: K8S_DOCS.ingress,
        symptom: symptom(run, 'reset'),
      },
    );
  }
  if (clusterOf(run.graph, to)?.id !== cluster.id) {
    return block(
      run,
      'ingress',
      `${to.name} is not a Service of ${cluster.name}`,
      'An Ingress forwards to Services of its own cluster.',
      {
        at,
        fix: `Place ${to.name} on ${cluster.name}.`,
        docsUrl: K8S_DOCS.ingress,
        symptom: symptom(run, 'reset'),
      },
    );
  }
  return toPods(run, cluster, to, port, { kind: 'ingress' }, 'http');
}

const symptomFor404 = 'HTTP/1.1 404 Not Found from the ingress controller (default backend)';

/** A packet reaches a cluster address: the ingress controller's IP, a LoadBalancer Service IP or a node port. */
export function clusterArrive(
  run: Run,
  cluster: Cluster,
  arrivalIp: string,
  origin: Origin,
  applyCloudFirewall: boolean,
): TraceOutcome {
  const { graph } = run;
  const { port, scheme } = run.target;
  const at = hostAt(cluster);

  if (applyCloudFirewall) {
    const blocked = checkCloudFirewall(run, cluster, arrivalIp, origin);
    if (blocked !== null) return blocked;
  }

  const addresses = kubernetesAddresses(graph);
  const balancer = graph.nodes.find(
    (node) =>
      addresses.loadBalancers.get(node.id) === arrivalIp &&
      clusterOf(graph, node)?.id === cluster.id,
  );
  if (balancer !== undefined) {
    if (!balancer.listen.some((listen) => listen.port === port)) {
      return block(
        run,
        'k8s-service',
        `The load balancer of ${balancer.name} has no port ${String(port)}`,
        `A LoadBalancer Service forwards only the ports it declares (${balancer.listen.map((l) => String(l.port)).join(', ') || 'none'}); the cloud load balancer drops the rest.`,
        {
          at: serviceAt(balancer),
          fix: `Connect to a port ${balancer.name} listens on.`,
          docsUrl: K8S_DOCS.loadBalancer,
          symptom: symptom(run, 'timeout', arrivalIp),
        },
      );
    }
    addHop(
      run,
      'k8s-service',
      'pass',
      `${arrivalIp}:${String(port)} is the LoadBalancer of Service ${balancer.name}`,
      'The cloud provider created an external load balancer for this Service and gave it its own IP. It forwards to the nodes, and kube-proxy hands the connection to a ready pod.',
      { at: serviceAt(balancer), docsUrl: K8S_DOCS.loadBalancer },
    );
    return toPods(run, cluster, balancer, port, { kind: 'outside', label: origin.label }, scheme);
  }

  if (arrivalIp === cluster.publicIp) return ingressEntry(run, cluster, arrivalIp);

  const node = (addresses.nodes.get(cluster.id) ?? []).find(
    (candidate) => candidate.publicIp === arrivalIp || candidate.privateIface?.ip === arrivalIp,
  );
  const service = graph.nodes.find(
    (candidate) =>
      addresses.nodePorts.get(candidate.id) === port &&
      clusterOf(graph, candidate)?.id === cluster.id,
  );
  if (node === undefined) {
    return block(
      run,
      'routing',
      `${arrivalIp} is not an address of ${cluster.name}`,
      'No node and no Service of the cluster has this address.',
      {
        at,
        symptom: symptom(run, 'timeout', arrivalIp),
      },
    );
  }
  if (service === undefined) {
    return block(
      run,
      'k8s-service',
      `No Service listens on node port ${String(port)} of ${node.name}`,
      `A NodePort Service opens one port from 30000-32767 on every node; nothing opened ${String(port)}, so the node refuses the connection.`,
      {
        at,
        fix: 'Set the Service type of the service to NodePort and connect to its node port.',
        docsUrl: K8S_DOCS.nodePort,
        symptom: symptom(run, 'refused', arrivalIp),
      },
    );
  }
  addHop(
    run,
    'k8s-service',
    'pass',
    `${node.name}:${String(port)} is the NodePort of Service ${service.name}`,
    'Every node of the cluster listens on the node port, even one that runs no pod of the service: kube-proxy forwards the connection to a ready pod wherever it is. The cloud firewall of the nodes has to allow the port.',
    { at: serviceAt(service), docsUrl: K8S_DOCS.nodePort },
  );
  return toPods(
    run,
    cluster,
    service,
    service.listen[0]?.port ?? port,
    { kind: 'outside', label: origin.label },
    scheme,
  );
}

/** The ingress controller listens on 80 and 443 behind its own LoadBalancer Service. */
function ingressEntry(run: Run, cluster: Cluster, ip: string): TraceOutcome {
  const { graph } = run;
  const { port, scheme } = run.target;
  const controller = cluster.kubernetes.ingressController;
  const at = hostAt(cluster);
  if (controller === null) {
    return block(
      run,
      'ingress',
      `${cluster.name} has no ingress controller`,
      `An Ingress is only a set of rules stored in the API. Something has to read them and listen on 80 and 443: an ingress controller such as ingress-nginx or Traefik, which runs as pods behind a LoadBalancer Service. Without one nothing answers at ${ip}, and every Ingress resource does nothing.`,
      {
        at,
        fix: `Install an ingress controller in ${cluster.name} (set Ingress controller in the cluster settings).`,
        docsUrl: K8S_DOCS.ingressController,
        symptom: symptom(run, 'timeout', ip),
      },
    );
  }
  if (port !== 80 && port !== 443) {
    return block(
      run,
      'k8s-service',
      `The ingress controller does not listen on ${String(port)}`,
      `${controller} is exposed by a LoadBalancer Service for ports 80 and 443 only.`,
      {
        at,
        fix: 'Use 80 or 443.',
        docsUrl: K8S_DOCS.ingressController,
        symptom: symptom(run, 'timeout', ip),
      },
    );
  }
  addHop(
    run,
    'k8s-service',
    'pass',
    `${ip}:${String(port)} is the LoadBalancer Service of ${controller}`,
    `${controller} runs as pods in the cluster and is exposed by a Service of type LoadBalancer; that Service is what owns this public IP. It reads the Ingress resources of every namespace and routes by Host and path.`,
    { at, docsUrl: K8S_DOCS.ingressController },
  );
  const ingresses = graph.nodes.filter(
    (node): node is ProxyNode =>
      node.kind === 'proxy' &&
      node.engine === 'ingress' &&
      clusterOf(graph, node)?.id === cluster.id,
  );
  const chosen =
    ingresses.find((ingress) => bestRoute(ingress, run.target.host, run.target.path) !== null) ??
    ingresses[0];
  if (chosen === undefined) {
    return block(
      run,
      'ingress',
      `${controller} has no Ingress rules`,
      'No Ingress resource exists in the cluster, so the controller answers every request with its default backend: 404.',
      {
        at,
        fix: 'Add an Ingress (a proxy with the Ingress engine) with a route for this host.',
        docsUrl: K8S_DOCS.ingress,
        symptom:
          scheme === 'https' || scheme === 'http' ? symptomFor404 : symptom(run, 'refused', ip),
      },
    );
  }
  return enterProxy(run, chosen);
}

/** Addresses owned by a cluster that are not a server's interface or public IP: LoadBalancer IPs, node and ClusterIP addresses. */
export function routeToCluster(run: Run, ip: string, client: Client): TraceOutcome | null {
  const { graph } = run;
  const addresses = kubernetesAddresses(graph);

  const clusterIpOwner = graph.nodes.find((node) => addresses.clusterIps.get(node.id) === ip);
  if (clusterIpOwner !== undefined) {
    const cluster = clusterOf(graph, clusterIpOwner);
    if (cluster === null) return null;
    if (client.node === null || clusterOf(graph, client.node)?.id !== cluster.id) {
      return block(
        run,
        'k8s-service',
        `${ip} is a ClusterIP of ${cluster.name}`,
        `A ClusterIP is a virtual address implemented by kube-proxy rules on the cluster nodes. It exists only inside the cluster; no route leads to it from anywhere else, whatever the firewalls say.`,
        {
          at: serviceAt(clusterIpOwner),
          fix: `Reach ${clusterIpOwner.name} through an Ingress, a LoadBalancer or NodePort Service, or kubectl port-forward.`,
          docsUrl: K8S_DOCS.service,
          symptom: symptom(run, 'timeout', ip),
        },
      );
    }
    addHop(
      run,
      'k8s-service',
      'pass',
      `${ip} is the ClusterIP of Service ${clusterIpOwner.name}`,
      'Inside the cluster the virtual IP works exactly like the Service name.',
      { at: serviceAt(clusterIpOwner), docsUrl: K8S_DOCS.service },
    );
    return toPods(
      run,
      cluster,
      clusterIpOwner,
      run.target.port,
      { kind: 'pod', node: client.node },
      run.target.scheme,
    );
  }

  const balancer = graph.nodes.find((node) => addresses.loadBalancers.get(node.id) === ip);
  const cluster = balancer === undefined ? null : clusterOf(graph, balancer);
  const nodeHost =
    cluster ??
    graph.hosts.find(
      (host) =>
        isCluster(host) &&
        (addresses.nodes.get(host.id) ?? []).some((node) => node.publicIp === ip),
    ) ??
    null;
  if (!isCluster(nodeHost)) return null;
  if (client.host !== null) {
    const stuck = outboundToInternet(run, client.host, false);
    if (stuck !== null) return stuck;
  }
  addHop(
    run,
    'routing',
    'pass',
    balancer === undefined
      ? `${ip} is a node of ${nodeHost.name}`
      : `${ip} is the external IP of the LoadBalancer Service ${balancer.name}`,
    'Traffic takes the public path, so the provider firewall applies.',
    { at: hostAt(nodeHost) },
  );
  return clusterArrive(run, nodeHost, ip, client.origin, true);
}
