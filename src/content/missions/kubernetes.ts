import {
  addApp,
  addCaddy,
  addCluster,
  addPostgres,
  addServer,
  addZone,
  allowPorts,
  deploy,
  fromInternet,
  newProject,
  publicIp,
  publishPort,
  routeTo,
  wire,
} from './builders';
import { clusterOf } from '../../engine/graph/kubernetes';
import {
  dependencyWorks,
  findService,
  reaches,
  servedThroughIngress,
} from '../../engine/missions/checks';
import type { GoalResult, Mission } from '../../engine/missions/types';
import { K8S_DOCS } from '../../engine/net/docs';
import type { InfraGraph } from '../../engine/model/types';

const SITE = 'https://app.example.com';

const notDone = (detail: string): GoalResult => ({ done: false, detail, trace: null });

function onCluster(graph: InfraGraph): GoalResult {
  for (const name of ['api', 'postgres']) {
    const node = findService(graph, name);
    if (node === undefined) return notDone(`${name} doesn't exist.`);
    if (clusterOf(graph, node) === null) return notDone(`${name} does not run on a cluster yet.`);
  }
  return { done: true, detail: null, trace: null };
}

function databaseStaysInside(graph: InfraGraph): GoalResult {
  const postgres = findService(graph, 'postgres');
  if (postgres === undefined) return notDone("postgres doesn't exist.");
  if (clusterOf(graph, postgres) === null)
    return notDone('postgres does not run on a cluster yet.');
  const type = postgres.placement?.kubernetes?.serviceType ?? 'ClusterIP';
  return type === 'ClusterIP'
    ? { done: true, detail: null, trace: null }
    : notDone(`The postgres Service is of type ${type}, which exposes it outside the cluster.`);
}

function autoscalerWorks(graph: InfraGraph): GoalResult {
  const api = findService(graph, 'api');
  if (api?.kind !== 'app') return notDone("api doesn't exist.");
  const cluster = clusterOf(graph, api);
  if (cluster === null) return notDone('api does not run on a cluster yet.');
  if (api.autoscaling === null) return notDone('Autoscaling is off for api.');
  if (!cluster.kubernetes.metricsServer) {
    return notDone(
      `${cluster.name} has no metrics-server, so the autoscaler cannot read CPU usage and never scales.`,
    );
  }
  return { done: true, detail: null, trace: null };
}

export const kubernetes: Mission = {
  id: 'kubernetes',
  number: 14,
  title: 'Move to Kubernetes',
  tagline: 'Pods, Services and an Ingress instead of docker compose.',
  topics: ['Pods and Services', 'Ingress', 'HPA and metrics-server', 'StatefulSet'],
  brief: [
    'Caddy, the api and Postgres run in Docker on web-1 (203.0.113.2), and https://app.example.com points at that server. Next to it there is a fresh k3s cluster with nothing on it: no ingress controller and no metrics-server.',
    'Kubernetes does not publish ports. A Service gives pods a stable name inside the cluster, and an Ingress, served by an ingress controller, lets HTTP traffic in from outside. The database must stay behind its ClusterIP Service: a NodePort or LoadBalancer would put it on the internet.',
    'Goal: api and postgres run on the cluster, https://app.example.com reaches api through an Ingress, postgres is not exposed outside the cluster, and the api scales with a working autoscaler.',
  ],
  build(random, now) {
    const project = newProject(14, 'Move to Kubernetes', random, now);
    const host = addServer(project, random, 'web-1');
    allowPorts(host, 'cloudFirewall', [22, 80, 443], random);
    const cluster = addCluster(project, random, {
      cni: 'calico',
      ingressController: null,
      metricsServer: false,
      certManager: true,
    });
    const caddy = addCaddy(project, random, { x: 60, y: 160 });
    const api = addApp(
      project,
      random,
      'api',
      { x: 380, y: 160 },
      { image: 'ghcr.io/acme/api:1.0' },
    );
    api.healthcheck = { path: '/health', intervalSec: 10 };
    const postgres = addPostgres(project, random, { x: 700, y: 160 });
    postgres.volume = { sizeGb: 10 };
    routeTo(project, random, caddy, api, 'app.example.com');
    wire(project, random, api, postgres);
    deploy(project, caddy, host, [publishPort(80), publishPort(443)]);
    deploy(project, api, host);
    deploy(project, postgres, host);
    addZone(project, random, 'route53', [{ name: 'app', value: publicIp(host) }]);
    project.layout[cluster.id] = { x: 380, y: 400 };
    return project;
  },
  goals: [
    {
      id: 'on-cluster',
      text: 'api and postgres run on the Kubernetes cluster',
      keep: false,
      check: onCluster,
    },
    {
      id: 'through-ingress',
      text: 'https://app.example.com reaches api through an Ingress',
      keep: false,
      check: (graph) => servedThroughIngress(graph, fromInternet(SITE), { service: 'api' }),
    },
    {
      id: 'db-inside',
      text: 'postgres stays behind a ClusterIP Service, not a NodePort or LoadBalancer',
      keep: false,
      check: databaseStaysInside,
    },
    {
      id: 'autoscaler',
      text: 'api has an autoscaler that can read CPU usage (metrics-server is on)',
      keep: false,
      check: autoscalerWorks,
    },
    {
      id: 'site-up',
      text: 'https://app.example.com keeps reaching api',
      keep: true,
      check: (graph) => reaches(graph, fromInternet(SITE), { service: 'api' }),
    },
    {
      id: 'db-works',
      text: 'api keeps reaching postgres',
      keep: true,
      check: (graph) => dependencyWorks(graph, { service: 'api' }, { service: 'postgres' }),
    },
  ],
  hints: [
    'Open the api service, go to the Deploy tab and set Server to the Kubernetes cluster (k3s). Do the same for postgres. On a cluster the Deploy tab shows Service type instead of published ports: leave both on ClusterIP for now.',
    'An Ingress does nothing without a controller. Select the cluster and set Ingress controller to ingress-nginx. Then add an Ingress from the left panel, place it on the cluster, and add a route for app.example.com to api on port 3000.',
    'The app record in the example.com zone still points at web-1. Change it to the ingress address of the cluster (shown in the cluster inspector). Check the result with a trace of https://app.example.com from the internet.',
    'For the autoscaler, switch Metrics server on in the cluster inspector, then turn Autoscaling on for api (Deploy tab, Autoscaling) with a CPU (vCPU) request set. Last, the old caddy proxy and the web-1 server are no longer in the path: delete both, or the Audit keeps reporting errors for them.',
  ],
  lessons: [
    {
      text: 'A Service is a stable name and virtual IP in front of pods that come and go. Inside a namespace the short name (postgres) resolves through kube-dns; ClusterIP is reachable only from inside the cluster.',
      docsUrl: K8S_DOCS.service,
    },
    {
      text: 'An Ingress is only a set of routing rules. An ingress controller (ingress-nginx, Traefik) turns them into a running reverse proxy, and without one nothing answers.',
      docsUrl: K8S_DOCS.ingressController,
    },
    {
      text: 'A readiness probe decides whether a pod gets traffic, a liveness probe decides whether it is restarted. The Service lists only Ready pods.',
      docsUrl: K8S_DOCS.probes,
    },
    {
      text: "The HorizontalPodAutoscaler divides measured CPU by the pod's CPU request. Without metrics-server it has no numbers, and without a request it has nothing to divide by.",
      docsUrl: K8S_DOCS.hpa,
    },
    {
      text: 'A database needs a StatefulSet and a PersistentVolumeClaim: a pod is disposable, a claim keeps the data when the pod is recreated on another node.',
      docsUrl: K8S_DOCS.statefulSet,
    },
  ],
};
