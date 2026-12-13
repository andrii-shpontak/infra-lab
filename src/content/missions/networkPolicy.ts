import {
  addApp,
  addCluster,
  addIngress,
  addPostgres,
  addZone,
  addWorker,
  deploy,
  fromInternet,
  newProject,
  routeTo,
  wire,
} from './builders';
import { isDefaultDeny } from '../../engine/graph/kubernetes';
import { blocked, dependencyWorks, findService, reaches } from '../../engine/missions/checks';
import type { GoalResult, Mission } from '../../engine/missions/types';
import { K8S_DOCS } from '../../engine/net/docs';
import type { InfraGraph } from '../../engine/model/types';

const NOT_FOUND = (name: string): GoalResult => ({
  done: false,
  detail: `${name} doesn't exist.`,
  trace: null,
});

function defaultDenyInProduction(graph: InfraGraph): GoalResult {
  const production = graph.environments.find((environment) => environment.name === 'production');
  const present = graph.networkPolicies.some(
    (policy) => policy.environmentId === production?.id && isDefaultDeny(policy),
  );
  return present
    ? { done: true, detail: null, trace: null }
    : {
        done: false,
        detail: 'No policy in production selects every pod and allows nothing.',
        trace: null,
      };
}

function webBlockedFromDatabase(graph: InfraGraph): GoalResult {
  const web = findService(graph, 'web');
  if (web === undefined) return NOT_FOUND('web');
  return blocked(graph, { source: { kind: 'service', nodeId: web.id }, target: 'postgres:5432' });
}

function cniEnforcesPolicies(graph: InfraGraph): GoalResult {
  const web = findService(graph, 'web');
  const host = graph.hosts.find((candidate) => candidate.id === web?.placement?.hostId);
  const cni = host?.kubernetes?.cni;
  return cni === undefined || cni === 'flannel'
    ? {
        done: false,
        detail:
          'The CNI is flannel, which does not enforce NetworkPolicies: they are stored and ignored.',
        trace: null,
      }
    : { done: true, detail: null, trace: null };
}

export const networkPolicy: Mission = {
  id: 'network-policy',
  number: 15,
  title: 'Default deny',
  tagline: 'In Kubernetes every pod can talk to every pod, until you say otherwise.',
  topics: ['NetworkPolicy', 'Default deny', 'CNI', 'Namespaces'],
  brief: [
    'The production namespace runs an ingress, web, api, postgres and a worker. Everything works, and every pod can reach every other pod: the web frontend can open a connection to the database it has no business talking to. One compromised pod is enough to reach the data.',
    'NetworkPolicy is the firewall of the cluster. Once a policy selects a pod, only what a policy allows gets in. The usual recipe is a default-deny policy for the whole namespace plus one small allow policy per service. And the cluster must run a CNI that enforces policies: flannel silently ignores them.',
    'Goal: production has a default-deny policy, api and worker reach postgres, web cannot, web still calls api, the ingress still serves web and api, and the CNI actually enforces policies.',
  ],
  build(random, now) {
    const project = newProject(15, 'Default deny', random, now);
    const cluster = addCluster(project, random, {
      cni: 'flannel',
      ingressController: 'ingress-nginx',
      metricsServer: true,
      certManager: true,
    });
    const ingress = addIngress(project, random, { x: 60, y: 80 });
    const web = addApp(
      project,
      random,
      'web',
      { x: 380, y: 40 },
      { image: 'ghcr.io/acme/web:1.0' },
    );
    const api = addApp(
      project,
      random,
      'api',
      { x: 380, y: 200 },
      { image: 'ghcr.io/acme/api:1.0' },
    );
    const worker = addWorker(project, random, 'worker', { x: 380, y: 360 });
    const postgres = addPostgres(project, random, { x: 700, y: 200 });
    postgres.volume = { sizeGb: 10 };
    routeTo(project, random, ingress, web, 'app.example.com');
    routeTo(project, random, ingress, api, 'app.example.com');
    const apiRoute = ingress.routes.find((route) => route.targetId === api.id);
    if (apiRoute === undefined) throw new Error('Expected the api route');
    apiRoute.pathPrefix = '/api';
    wire(project, random, web, api);
    wire(project, random, api, postgres);
    wire(project, random, worker, postgres);
    for (const node of [ingress, web, api, worker, postgres]) deploy(project, node, cluster);
    addZone(project, random, 'route53', [{ name: 'app', value: cluster.publicIp ?? '' }]);
    return project;
  },
  goals: [
    {
      id: 'default-deny',
      text: 'production has a default-deny NetworkPolicy',
      keep: false,
      check: defaultDenyInProduction,
    },
    {
      id: 'web-blocked',
      text: 'web cannot reach postgres',
      keep: false,
      check: webBlockedFromDatabase,
    },
    {
      id: 'cni',
      text: 'The cluster runs a CNI that enforces NetworkPolicies',
      keep: false,
      check: cniEnforcesPolicies,
    },
    {
      id: 'api-db',
      text: 'api keeps reaching postgres',
      keep: true,
      check: (graph) => dependencyWorks(graph, { service: 'api' }, { service: 'postgres' }),
    },
    {
      id: 'worker-db',
      text: 'worker keeps reaching postgres',
      keep: true,
      check: (graph) => dependencyWorks(graph, { service: 'worker' }, { service: 'postgres' }),
    },
    {
      id: 'web-api',
      text: 'web keeps reaching api',
      keep: true,
      check: (graph) => dependencyWorks(graph, { service: 'web' }, { service: 'api' }),
    },
    {
      id: 'ingress-web',
      text: 'https://app.example.com still reaches web through the ingress',
      keep: true,
      check: (graph) => reaches(graph, fromInternet('https://app.example.com'), { service: 'web' }),
    },
    {
      id: 'ingress-api',
      text: 'https://app.example.com/api still reaches api through the ingress',
      keep: true,
      check: (graph) =>
        reaches(graph, fromInternet('https://app.example.com/api'), { service: 'api' }),
    },
  ],
  hints: [
    'Trace web to postgres:5432 from the Trace panel: it arrives, because without a policy nothing is isolated. Open the Network policies editor of the production environment and add a policy with Applies to set to All services and no rules: that is default deny.',
    'Now everything is blocked, including the traffic that should work. Add a policy for postgres: Applies to postgres, with one rule From services api and worker, Ports 5432. Watch the trace of api to postgres turn green again, and web to postgres stay red.',
    'The ingress needs a way in too. Add a policy for web and one for api, each with a rule that has From ingress controller switched on, and the ports 3000. Web also calls api, so the api policy needs a second rule with From services web, port 3000. Then check https://app.example.com and https://app.example.com/api from the internet.',
    'The web to postgres trace is still green? The cluster uses flannel, which ignores NetworkPolicies. Select the cluster and change CNI to calico (or cilium): the trace then shows the policy that drops the connection.',
  ],
  lessons: [
    {
      text: 'Without a policy, every pod accepts traffic from every other pod in the cluster, in every namespace. Isolation in Kubernetes is opt-in, per pod, by selecting it with a NetworkPolicy.',
      docsUrl: K8S_DOCS.networkPolicy,
    },
    {
      text: 'Policies only add allowances. A default-deny policy selects every pod and allows nothing; each other policy opens one specific path on top of it.',
      docsUrl: K8S_DOCS.networkPolicy,
    },
    {
      text: "Allowing the ingress means allowing the ingress controller's pods, which live in their own namespace. Traffic that arrives from outside the cluster is not matched by a pod selector.",
      docsUrl: K8S_DOCS.ingressController,
    },
    {
      text: 'NetworkPolicy is enforced by the CNI plugin, not by Kubernetes itself. Calico and Cilium enforce it; flannel accepts the objects and does nothing, which is worse than having none.',
      docsUrl: K8S_DOCS.networkPlugins,
    },
  ],
};
