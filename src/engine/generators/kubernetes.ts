import {
  clusterOf,
  DATABASE_CPU_REQUEST,
  ingressControllerNamespace,
  isCluster,
  type Cluster,
} from '../graph/kubernetes';
import type {
  AppNode,
  DatabaseNode,
  Environment,
  InfraGraph,
  InfraNode,
  NetworkPolicy,
  ProxyNode,
} from '../model/types';
import type { TraceLocation } from '../reachability/types';
import { resolveNodeVariables } from '../variables/resolve';
import { DATA_PATH, DATABASE_IMAGE } from './compose';
import { kubernetesReadme } from './kubernetesReadme';
import type { GeneratedFile, GeneratorNote, LineSpan } from './types';
import { quoted, yamlLines } from './yamlOutput';

type Doc = Record<string, unknown>;

/** One Kubernetes object of one environment, with the file it lives in under `base/`. */
interface K8sObject {
  kind: string;
  name: string;
  doc: Doc;
  /** Path under the base directory; several objects may share a file. */
  file: string;
  at: TraceLocation;
}

interface SecretFile {
  service: string;
  at: TraceLocation;
  entries: { key: string; value: string }[];
}

interface EnvironmentManifests {
  environment: Environment;
  objects: K8sObject[];
  secrets: SecretFile[];
}

const serviceAt = (node: InfraNode): TraceLocation => ({ type: 'service', id: node.id });
const label = (name: string): Record<string, string> => ({ 'app.kubernetes.io/name': name });
const key = (object: { kind: string; name: string }): string => `${object.kind}/${object.name}`;

const INGRESS_CLASS = { 'ingress-nginx': 'nginx', traefik: 'traefik' } as const;

function cpuString(cpu: number): string {
  return cpu >= 1 && Number.isInteger(cpu) ? String(cpu) : `${String(Math.round(cpu * 1000))}m`;
}

/** `node:22-alpine` → name `node`, tag `22-alpine`; a registry port (`host:5000/app`) is not a tag. */
function splitImage(image: string): { name: string; tag: string | null } {
  const at = image.lastIndexOf(':');
  return at === -1 || image.indexOf('/', at) !== -1
    ? { name: image, tag: null }
    : { name: image.slice(0, at), tag: image.slice(at + 1) };
}

function imageOf(node: AppNode | DatabaseNode, notes: GeneratorNote[]): string {
  if (node.kind === 'database') return `${DATABASE_IMAGE[node.engine]}:${node.version}`;
  if (node.source.type === 'image') return node.source.image;
  notes.push({
    message: `${node.name} builds from ${node.source.repo}: build and push an image, then set it as the image of ${node.name} in the Kubernetes manifests (the placeholder is ${node.name}:latest).`,
    at: serviceAt(node),
  });
  return `${node.name}:latest`;
}

function environmentVariables(
  graph: InfraGraph,
  node: InfraNode,
  notes: GeneratorNote[],
): { plain: Record<string, string>; secret: { key: string; value: string }[] } {
  const plain: Record<string, string> = {};
  const secret: { key: string; value: string }[] = [];
  for (const variable of resolveNodeVariables(graph, node.id)) {
    if (variable.builtin) continue;
    if (variable.problems.length > 0) {
      notes.push({
        message: `${node.name}.${variable.key} refers to something that does not resolve, so its value is exported as written.`,
        at: serviceAt(node),
      });
    }
    if (variable.secret) secret.push({ key: variable.key, value: variable.value });
    else plain[variable.key] = variable.value;
  }
  return { plain, secret };
}

function workload(
  node: AppNode | DatabaseNode,
  hasHpa: boolean,
  config: { plain: boolean; secret: boolean },
  notes: GeneratorNote[],
): K8sObject {
  const container: Doc = { name: node.name, image: imageOf(node, notes) };
  if (node.kind === 'app' && node.startCommand !== null) {
    container['command'] = ['sh', '-c', node.startCommand];
  }
  const ports = [...new Set(node.listen.map((listen) => listen.port))];
  if (ports.length > 0) container['ports'] = ports.map((port) => ({ containerPort: port }));
  const envFrom: Doc[] = [];
  if (config.plain) envFrom.push({ configMapRef: { name: `${node.name}-config` } });
  if (config.secret) envFrom.push({ secretRef: { name: `${node.name}-secrets` } });
  if (envFrom.length > 0) container['envFrom'] = envFrom;
  if (node.kind === 'database' && node.engine === 'postgres') {
    // A fresh volume has a lost+found directory at its root, which initdb refuses to initialise over.
    container['env'] = [{ name: 'PGDATA', value: `${DATA_PATH.postgres}/pgdata` }];
  }

  if (node.kind === 'app') {
    const requests = {
      cpu: cpuString(node.resources.cpu),
      memory: `${String(node.resources.memoryMb)}Mi`,
    };
    container['resources'] = { requests, limits: { ...requests } };
    const port = node.listen[0]?.port;
    if (node.healthcheck !== null && port !== undefined) {
      const probe = (): Doc => ({
        httpGet: { path: node.healthcheck?.path ?? '/', port },
        periodSeconds: node.healthcheck?.intervalSec ?? 10,
      });
      container['readinessProbe'] = probe();
      container['livenessProbe'] = { ...probe(), initialDelaySeconds: 10 };
    }
  } else {
    container['resources'] = { requests: { cpu: cpuString(DATABASE_CPU_REQUEST) } };
  }

  const pod: Doc = { metadata: { labels: label(node.name) }, spec: { containers: [container] } };
  const base: Doc = {
    metadata: { name: node.name, labels: label(node.name) },
  };
  if (node.kind === 'database' && node.volume !== null) {
    container['volumeMounts'] = [{ name: 'data', mountPath: DATA_PATH[node.engine] }];
    return {
      kind: 'StatefulSet',
      name: node.name,
      file: `${node.name}/statefulset.yaml`,
      at: serviceAt(node),
      doc: {
        apiVersion: 'apps/v1',
        kind: 'StatefulSet',
        ...base,
        spec: {
          serviceName: node.name,
          replicas: 1,
          selector: { matchLabels: label(node.name) },
          template: pod,
          volumeClaimTemplates: [
            {
              metadata: { name: 'data' },
              spec: {
                accessModes: ['ReadWriteOnce'],
                resources: { requests: { storage: `${String(node.volume.sizeGb)}Gi` } },
              },
            },
          ],
        },
      },
    };
  }
  const replicas =
    node.kind === 'app' && !hasHpa ? node.replicas : node.kind === 'database' ? 1 : null;
  return {
    kind: 'Deployment',
    name: node.name,
    file: `${node.name}/deployment.yaml`,
    at: serviceAt(node),
    doc: {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      ...base,
      spec: {
        ...(replicas === null ? {} : { replicas }),
        selector: { matchLabels: label(node.name) },
        template: pod,
      },
    },
  };
}

function serviceObject(node: AppNode | DatabaseNode): K8sObject {
  const placement = node.placement?.kubernetes;
  const type = placement?.serviceType ?? 'ClusterIP';
  const ports = [...new Set(node.listen.map((listen) => listen.port))].map((port) => ({
    name: `port-${String(port)}`,
    port,
    targetPort: port,
    ...(type === 'NodePort' && placement?.nodePort != null ? { nodePort: placement.nodePort } : {}),
  }));
  return {
    kind: 'Service',
    name: node.name,
    file: `${node.name}/service.yaml`,
    at: serviceAt(node),
    doc: {
      apiVersion: 'v1',
      kind: 'Service',
      metadata: { name: node.name, labels: label(node.name) },
      spec: { type, selector: label(node.name), ports },
    },
  };
}

function ingressObject(
  graph: InfraGraph,
  cluster: Cluster,
  proxy: ProxyNode,
  notes: GeneratorNote[],
): K8sObject {
  const controller = cluster.kubernetes.ingressController;
  const byHost = new Map<string, Doc[]>();
  for (const route of proxy.routes) {
    const target = graph.nodes.find((node) => node.id === route.targetId);
    if (target === undefined || clusterOf(graph, target)?.id !== cluster.id) {
      notes.push({
        message: `${proxy.name} routes ${route.host || 'any host'}${route.pathPrefix} to a service that is not on ${cluster.name}, so the Ingress leaves the rule out: an Ingress can only point at Services of its own cluster.`,
        at: serviceAt(proxy),
      });
      continue;
    }
    const paths = byHost.get(route.host) ?? [];
    if (paths.some((path) => path['path'] === route.pathPrefix)) {
      notes.push({
        message: `${proxy.name} has several routes for ${route.host || 'any host'}${route.pathPrefix}: an Ingress sends one path to one Service, so only the first is written. Balance across pods with replicas instead.`,
        at: serviceAt(proxy),
      });
      continue;
    }
    paths.push({
      path: route.pathPrefix,
      pathType: 'Prefix',
      backend: { service: { name: target.name, port: { number: route.targetPort } } },
    });
    byHost.set(route.host, paths);
  }
  const hosts = [...byHost.keys()].filter((host) => host !== '');
  const spec: Doc = {};
  if (controller === null) {
    notes.push({
      message: `${cluster.name} has no ingress controller: ${proxy.name} is written as an Ingress, but nothing serves it until one is installed.`,
      at: serviceAt(proxy),
    });
  } else {
    spec['ingressClassName'] = INGRESS_CLASS[controller];
  }
  if (proxy.tls !== 'off' && hosts.length > 0 && proxy.tls !== 'internal') {
    spec['tls'] = [{ hosts, secretName: `${proxy.name}-tls` }];
  }
  spec['rules'] = [...byHost].map(([host, paths]) => ({
    ...(host === '' ? {} : { host }),
    http: { paths },
  }));
  const annotations: Record<string, string> = {};
  if (proxy.tls === 'auto') {
    annotations['cert-manager.io/cluster-issuer'] = 'letsencrypt';
    notes.push({
      message: cluster.kubernetes.certManager
        ? `${proxy.name} asks cert-manager for a Let's Encrypt certificate through the ClusterIssuer "letsencrypt": apply ${clusterRoot(graph, cluster)}/cluster/ once, or the TLS secret ${proxy.name}-tls never appears.`
        : `${cluster.name} has no cert-manager, and ${proxy.name} asks it for a Let's Encrypt certificate (ClusterIssuer "letsencrypt"): install cert-manager and create that issuer, or the TLS secret ${proxy.name}-tls never appears.`,
      at: serviceAt(proxy),
    });
  } else if (proxy.tls === 'origin-ca') {
    notes.push({
      message: `${proxy.name} expects a TLS secret named ${proxy.name}-tls holding a Cloudflare Origin CA certificate: create it with kubectl create secret tls.`,
      at: serviceAt(proxy),
    });
  } else if (proxy.tls === 'internal') {
    notes.push({
      message: `${proxy.name} has no tls section, so the ingress controller serves its own self-signed default certificate.`,
      at: serviceAt(proxy),
    });
  }
  return {
    kind: 'Ingress',
    name: proxy.name,
    file: 'ingress.yaml',
    at: serviceAt(proxy),
    doc: {
      apiVersion: 'networking.k8s.io/v1',
      kind: 'Ingress',
      metadata: {
        name: proxy.name,
        ...(Object.keys(annotations).length > 0 ? { annotations } : {}),
      },
      spec,
    },
  };
}

/** Cluster-wide, so it lives outside the per-environment kustomize overlays. */
function clusterIssuer(graph: InfraGraph, cluster: Cluster, ingress: ProxyNode): K8sObject {
  const controller = cluster.kubernetes.ingressController;
  return {
    kind: 'ClusterIssuer',
    name: 'letsencrypt',
    file: 'cluster-issuer.yaml',
    at: serviceAt(ingress),
    doc: {
      apiVersion: 'cert-manager.io/v1',
      kind: 'ClusterIssuer',
      metadata: { name: 'letsencrypt' },
      spec: {
        acme: {
          server: 'https://acme-v02.api.letsencrypt.org/directory',
          email: `admin@${graph.dnsZones[0]?.domain ?? 'example.com'}`,
          privateKeySecretRef: { name: 'letsencrypt-account-key' },
          solvers: [
            {
              http01: {
                ingress: controller === null ? {} : { ingressClassName: INGRESS_CLASS[controller] },
              },
            },
          ],
        },
      },
    },
  };
}

function hpaObject(node: AppNode, kind: 'Deployment'): K8sObject | null {
  if (node.autoscaling === null) return null;
  return {
    kind: 'HorizontalPodAutoscaler',
    name: node.name,
    file: `hpa-${node.name}.yaml`,
    at: serviceAt(node),
    doc: {
      apiVersion: 'autoscaling/v2',
      kind: 'HorizontalPodAutoscaler',
      metadata: { name: node.name },
      spec: {
        scaleTargetRef: { apiVersion: 'apps/v1', kind, name: node.name },
        minReplicas: node.autoscaling.min,
        maxReplicas: node.autoscaling.max,
        metrics: [
          {
            type: 'Resource',
            resource: {
              name: 'cpu',
              target: {
                type: 'Utilization',
                averageUtilization: node.autoscaling.targetCpuPercent,
              },
            },
          },
        ],
      },
    },
  };
}

function policyObjects(
  graph: InfraGraph,
  cluster: Cluster,
  environment: Environment,
  names: Set<string>,
): K8sObject[] {
  const taken = new Set<string>();
  const uniqueName = (base: string): string => {
    let name = base;
    for (let n = 2; taken.has(name); n += 1) name = `${base}-${String(n)}`;
    taken.add(name);
    return name;
  };
  return graph.networkPolicies
    .filter((policy) => policy.environmentId === environment.id)
    .map((policy: NetworkPolicy): K8sObject => {
      const target =
        policy.serviceName === null
          ? undefined
          : graph.nodes.find(
              (node) => node.environmentId === environment.id && node.name === policy.serviceName,
            );
      const name = uniqueName(
        policy.serviceName === null
          ? policy.ingress.length === 0
            ? 'default-deny-ingress'
            : 'allow-ingress'
          : `${policy.serviceName}-ingress`,
      );
      names.add(name);
      const ingress = policy.ingress.map((rule) => {
        const from: Doc[] = [
          ...rule.fromServices.map((service) => ({
            podSelector: { matchLabels: label(service) },
          })),
          ...(rule.fromIngress
            ? [
                {
                  namespaceSelector: {
                    matchLabels: {
                      'kubernetes.io/metadata.name': ingressControllerNamespace(cluster),
                    },
                  },
                },
              ]
            : []),
        ];
        // A rule that names no source is `podSelector: {}`: every pod of the namespace.
        const sources = from.length === 0 ? [{ podSelector: {} }] : from;
        return {
          from: sources,
          ...(rule.ports.length > 0
            ? { ports: rule.ports.map((port) => ({ protocol: 'TCP', port })) }
            : {}),
        };
      });
      return {
        kind: 'NetworkPolicy',
        name,
        file: `networkpolicy-${name}.yaml`,
        at: target === undefined ? { type: 'host', id: cluster.id } : serviceAt(target),
        doc: {
          apiVersion: 'networking.k8s.io/v1',
          kind: 'NetworkPolicy',
          metadata: { name },
          spec: {
            podSelector:
              policy.serviceName === null ? {} : { matchLabels: label(policy.serviceName) },
            policyTypes: ['Ingress'],
            ...(ingress.length > 0 ? { ingress } : {}),
          },
        },
      };
    });
}

function environmentManifests(
  graph: InfraGraph,
  cluster: Cluster,
  environment: Environment,
  notes: GeneratorNote[],
): EnvironmentManifests {
  const nodes = graph.nodes.filter(
    (node) => node.environmentId === environment.id && clusterOf(graph, node)?.id === cluster.id,
  );
  const objects: K8sObject[] = [];
  const secrets: SecretFile[] = [];
  for (const node of nodes) {
    if (node.kind === 'proxy') {
      if (node.engine === 'ingress') {
        objects.push(ingressObject(graph, cluster, node, notes));
      } else {
        notes.push({
          message: `${node.name} is a ${node.engine} proxy placed on a cluster: no manifests are written for it. Replace it with an Ingress and an ingress controller.`,
          at: serviceAt(node),
        });
      }
      continue;
    }
    const variables = environmentVariables(graph, node, notes);
    const hasPlain = Object.keys(variables.plain).length > 0;
    const hasSecret = variables.secret.length > 0;
    const hpa = node.kind === 'app' ? hpaObject(node, 'Deployment') : null;
    const main = workload(node, hpa !== null, { plain: hasPlain, secret: hasSecret }, notes);
    if (hpa !== null) {
      hpa.doc = {
        ...hpa.doc,
        spec: {
          ...(hpa.doc['spec'] as Doc),
          scaleTargetRef: { apiVersion: 'apps/v1', kind: main.kind, name: node.name },
        },
      };
    }
    objects.push(main, serviceObject(node));
    if (hasPlain) {
      objects.push({
        kind: 'ConfigMap',
        name: `${node.name}-config`,
        file: `${node.name}/configmap.yaml`,
        at: serviceAt(node),
        doc: {
          apiVersion: 'v1',
          kind: 'ConfigMap',
          metadata: { name: `${node.name}-config` },
          data: variables.plain,
        },
      });
    }
    if (hasSecret) {
      objects.push({
        kind: 'Secret',
        name: `${node.name}-secrets`,
        file: `${node.name}/secret.yaml`,
        at: serviceAt(node),
        doc: {
          apiVersion: 'v1',
          kind: 'Secret',
          metadata: { name: `${node.name}-secrets` },
          type: 'Opaque',
          stringData: Object.fromEntries(
            variables.secret.map((entry) => [entry.key, quoted(`\${${entry.key}}`)]),
          ),
        },
      });
      secrets.push({ service: node.name, at: serviceAt(node), entries: variables.secret });
    }
    if (hpa !== null) objects.push(hpa);
  }
  objects.push(...policyObjects(graph, cluster, environment, new Set()));
  return { environment, objects, secrets };
}

function textOf(doc: Doc): string {
  return yamlLines(doc).join('\n');
}

/** Documents joined with `---`, with the line range each one occupies. */
function joinDocs(objects: K8sObject[]): { content: string; spans: LineSpan[] } {
  const lines: string[] = [];
  const spans: LineSpan[] = [];
  objects.forEach((object, index) => {
    if (index > 0) lines.push('---');
    const docLines = yamlLines(object.doc);
    spans.push({ at: object.at, from: lines.length + 1, to: lines.length + docLines.length });
    lines.push(...docLines);
  });
  return { content: `${lines.join('\n')}\n`, spans };
}

function groupByFile(objects: K8sObject[]): Map<string, K8sObject[]> {
  const files = new Map<string, K8sObject[]>();
  for (const object of objects) files.set(object.file, [...(files.get(object.file) ?? []), object]);
  return files;
}

const KUSTOMIZE = { apiVersion: 'kustomize.config.k8s.io/v1beta1', kind: 'Kustomization' };

function kustomization(body: Doc): string {
  return `${textOf({ ...KUSTOMIZE, ...body })}\n`;
}

/** Same object once the fields that overlays set through their own transformers are removed. */
function neutral(object: K8sObject): string {
  const doc = structuredClone(object.doc);
  if (object.kind === 'Deployment' || object.kind === 'StatefulSet') {
    const spec = doc['spec'] as Doc;
    const template = spec['template'] as Doc;
    const podSpec = template['spec'] as { containers: Doc[] };
    for (const container of podSpec.containers) container['image'] = '';
    if (object.kind === 'Deployment') delete spec['replicas'];
  }
  return JSON.stringify(doc);
}

const replicasOf = (object: K8sObject): number | undefined =>
  (object.doc['spec'] as { replicas?: number }).replicas;

const imageOfObject = (object: K8sObject): string =>
  ((object.doc['spec'] as Doc)['template'] as { spec: { containers: { image: string }[] } }).spec
    .containers[0]?.image ?? '';

const OBJECT_KEYS = new Set(['apiVersion', 'kind', 'metadata']);

const isMap = (value: unknown): value is Doc =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * A top-level `$patch: replace` does not discard fields the base has and the overlay does not, so
 * every body section is replaced on its own and a section that only the base has is nulled.
 */
function replacePatch(original: Doc, doc: Doc): string {
  const patch: Doc = {};
  for (const [field, value] of Object.entries(doc)) {
    if (field === 'metadata') {
      const { annotations, ...rest } = value as Doc;
      const had = isMap((original['metadata'] as Doc)['annotations']);
      patch['metadata'] = {
        ...rest,
        ...(isMap(annotations)
          ? { annotations: { $patch: 'replace', ...annotations } }
          : had
            ? { annotations: null }
            : {}),
      };
    } else if (OBJECT_KEYS.has(field) || !isMap(value)) {
      patch[field] = value;
    } else {
      patch[field] = { $patch: 'replace', ...value };
    }
  }
  for (const field of Object.keys(original)) {
    if (!(field in doc)) patch[field] = null;
  }
  return textOf(patch);
}

function deletePatch(doc: Doc): string {
  const { name } = doc['metadata'] as { name: string };
  return textOf({
    $patch: 'delete',
    apiVersion: doc['apiVersion'],
    kind: doc['kind'],
    metadata: { name },
  });
}

interface Overlay {
  environment: Environment;
  extraObjects: K8sObject[];
  kustomization: Doc;
}

function overlayFor(manifests: EnvironmentManifests, base: EnvironmentManifests): Overlay {
  const baseByKey = new Map(base.objects.map((object) => [key(object), object]));
  const envByKey = new Map(manifests.objects.map((object) => [key(object), object]));
  const replicas: { name: string; count: number }[] = [];
  const images: { name: string; newName?: string; newTag?: string }[] = [];
  const patches: { patch: string }[] = [];
  const extraObjects: K8sObject[] = [];

  for (const object of manifests.objects) {
    if (object.kind === 'Secret') continue;
    const original = baseByKey.get(key(object));
    if (original === undefined) {
      extraObjects.push(object);
      continue;
    }
    if (neutral(object) !== neutral(original)) {
      patches.push({ patch: replacePatch(original.doc, object.doc) });
    }
    if (object.kind === 'Deployment' || object.kind === 'StatefulSet') {
      const was = replicasOf(original);
      const now = replicasOf(object);
      if (was !== undefined && now !== undefined && was !== now && object.kind === 'Deployment') {
        replicas.push({ name: object.name, count: now });
      }
      const from = splitImage(imageOfObject(original));
      const to = splitImage(imageOfObject(object));
      if (from.name !== to.name || from.tag !== to.tag) {
        images.push({
          name: from.name,
          ...(from.name === to.name ? {} : { newName: to.name }),
          ...(to.tag === null ? {} : { newTag: to.tag }),
        });
      }
    }
  }
  for (const object of base.objects) {
    if (!envByKey.has(key(object))) patches.push({ patch: deletePatch(object.doc) });
  }

  const baseSecrets = new Set(base.objects.filter((o) => o.kind === 'Secret').map((o) => o.name));
  const secretGenerator = manifests.secrets.map((secret) => ({
    name: `${secret.service}-secrets`,
    behavior: baseSecrets.has(`${secret.service}-secrets`) ? 'replace' : 'create',
    envs: [`${secret.service}.env`],
  }));
  const resources = [
    '../../base',
    'namespace.yaml',
    ...[...groupByFile(extraObjects).keys()].map((file) => file),
  ];
  const kustomizationDoc: Doc = {
    namespace: manifests.environment.name,
    resources,
    ...(replicas.length > 0 ? { replicas } : {}),
    ...(images.length > 0 ? { images } : {}),
    ...(patches.length > 0 ? { patches } : {}),
    ...(secretGenerator.length > 0 ? { secretGenerator } : {}),
  };
  return { environment: manifests.environment, extraObjects, kustomization: kustomizationDoc };
}

function clusterRoot(graph: InfraGraph, cluster: Cluster): string {
  return graph.hosts.filter(isCluster).length > 1 ? `k8s/${cluster.name}` : 'k8s';
}

function secretEnv(secret: SecretFile): string {
  return `${secret.entries.map((entry) => `${entry.key}=${entry.value}`).join('\n')}\n`;
}

/** The `k8s/` directory: kustomize base from the first environment, one overlay per environment. */
export function kubernetesFiles(graph: InfraGraph, notes: GeneratorNote[]): GeneratedFile[] {
  const files: GeneratedFile[] = [];
  const raw: GeneratorNote[] = [];
  for (const cluster of graph.hosts.filter(isCluster)) {
    const root = clusterRoot(graph, cluster);
    const manifests = graph.environments
      .map((environment) => environmentManifests(graph, cluster, environment, raw))
      .filter((entry) => entry.objects.length > 0);
    const base = manifests[0];
    if (base === undefined) continue;
    const common = { hostId: cluster.id };

    const baseFiles = groupByFile(base.objects);
    for (const [file, objects] of baseFiles) {
      const { content, spans } = joinDocs(objects);
      files.push({
        path: `${root}/base/${file}`,
        language: 'yaml',
        content,
        spans,
        environmentId: base.environment.id,
        ...common,
      });
    }
    files.push({
      path: `${root}/base/kustomization.yaml`,
      language: 'yaml',
      content: kustomization({ resources: [...baseFiles.keys()] }),
      spans: [],
      environmentId: null,
      ...common,
    });

    for (const environment of manifests) {
      const overlay = overlayFor(environment, base);
      const dir = `${root}/overlays/${environment.environment.name}`;
      const env = { ...common, environmentId: environment.environment.id };
      files.push({
        path: `${dir}/kustomization.yaml`,
        language: 'yaml',
        content: kustomization(overlay.kustomization),
        spans: [],
        ...env,
      });
      files.push({
        path: `${dir}/namespace.yaml`,
        language: 'yaml',
        content: `${textOf({ apiVersion: 'v1', kind: 'Namespace', metadata: { name: environment.environment.name } })}\n`,
        spans: [],
        ...env,
      });
      for (const [file, objects] of groupByFile(overlay.extraObjects)) {
        const { content, spans } = joinDocs(objects);
        files.push({ path: `${dir}/${file}`, language: 'yaml', content, spans, ...env });
      }
      for (const secret of environment.secrets) {
        files.push({
          path: `${dir}/${secret.service}.env`,
          language: 'dotenv',
          content: secretEnv(secret),
          spans: [{ at: secret.at, from: 1, to: secret.entries.length }],
          ...env,
        });
      }
    }
    const autoIngress = graph.nodes.find(
      (node): node is ProxyNode =>
        node.kind === 'proxy' &&
        node.engine === 'ingress' &&
        node.tls === 'auto' &&
        clusterOf(graph, node)?.id === cluster.id,
    );
    const issuer = cluster.kubernetes.certManager && autoIngress !== undefined;
    if (issuer) {
      const { content, spans } = joinDocs([clusterIssuer(graph, cluster, autoIngress)]);
      files.push({
        path: `${root}/cluster/cluster-issuer.yaml`,
        language: 'yaml',
        content,
        spans,
        hostId: cluster.id,
        environmentId: null,
      });
    }
    files.push({
      path: `${root}/.gitignore`,
      language: 'shell',
      content: 'overlays/*/*.env\n',
      spans: [],
      hostId: cluster.id,
      environmentId: null,
    });
    files.push({
      path: `${root}/README.md`,
      language: 'markdown',
      content: kubernetesReadme(
        graph,
        cluster,
        root,
        manifests.map((entry) => ({
          environment: entry.environment,
          secrets: entry.secrets.map((secret) => secret.service),
        })),
        base.objects.map((object) => ({ kind: object.kind, name: object.name })),
        issuer,
      ),
      spans: [],
      hostId: cluster.id,
      environmentId: null,
    });
  }
  for (const note of raw) {
    if (!notes.some((seen) => seen.message === note.message)) notes.push(note);
  }
  return files;
}
