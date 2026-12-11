import {
  addApp,
  addCaddy,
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
import { subnetPlacements } from '../../engine/graph/derived';
import { createPrivateNetwork } from '../../engine/graph/factories';
import { addNetwork, attachHost } from '../../engine/graph/topology';
import {
  blocked,
  dependencyWorks,
  findService,
  hostOf,
  reaches,
  reachesInternet,
  servedThroughLoadBalancer,
} from '../../engine/missions/checks';
import { AWS_DOCS } from '../../engine/net/docs';
import type { GoalResult, Mission } from '../../engine/missions/types';
import type { InfraGraph } from '../../engine/model/types';
import { trace } from '../../engine/reachability/trace';

const REGISTRY = 'https://registry-1.docker.io';

function apiIsPrivate(graph: InfraGraph): GoalResult {
  const api = findService(graph, 'api');
  const host = api === undefined ? undefined : hostOf(graph, api);
  if (host === undefined)
    return { done: false, detail: 'api is not deployed on a server.', trace: null };
  if (host.publicIp !== null) {
    return { done: false, detail: `api runs on ${host.name}, which has a public IP.`, trace: null };
  }
  const exposed = subnetPlacements(graph, host).find(
    ({ subnet }) => subnet.route === 'internet-gateway',
  );
  return exposed === undefined
    ? { done: true, detail: null, trace: null }
    : {
        done: false,
        detail: `${host.name} sits in ${exposed.subnet.name}, a public subnet.`,
        trace: null,
      };
}

function databaseIsManaged(graph: InfraGraph): GoalResult {
  const database = findService(graph, 'postgres');
  const host = database === undefined ? undefined : hostOf(graph, database);
  if (host?.kind !== 'managed-database' || host.endpoint === null) {
    return {
      done: false,
      detail: 'postgres still runs in Docker on a server, not on RDS.',
      trace: null,
    };
  }
  const outside = blocked(graph, fromInternet(`tcp://${host.endpoint}:5432`));
  if (!outside.done) return outside;
  return dependencyWorks(graph, { service: 'api' }, { service: 'postgres' });
}

function leavesThroughNat(graph: InfraGraph): GoalResult {
  const result = reachesInternet(graph, { service: 'api' }, REGISTRY);
  if (!result.done || result.trace === null) return result;
  const viaNat = trace(graph, result.trace).hops.some((hop) => hop.title.includes('NAT gateway'));
  return viaNat
    ? result
    : {
        done: false,
        detail:
          'api reaches the registry, but not through a NAT gateway: it still has a public address.',
        trace: result.trace,
      };
}

export const awsStyle: Mission = {
  id: 'aws-style',
  number: 12,
  title: 'The AWS way',
  tagline: 'Public front door, private rooms.',
  topics: ['VPC subnets', 'Application Load Balancer', 'NAT gateway', 'RDS'],
  brief: [
    'Everything runs on one EC2 instance, web-1 (203.0.113.2), in a public subnet: Caddy, the api and Postgres, with ports 22, 80, 443 and 5432 open to the whole world. It works, and it is exactly how AWS accounts get breached.',
    'The AWS way splits this up. A load balancer takes the traffic in public subnets. The api moves to an instance in a private subnet with no public address, and the database becomes a managed RDS instance that only the VPC can reach. A private instance still needs to pull images and call APIs, which is the job of a NAT gateway.',
    'Goal: https://app.example.com reaches the api through an ALB, the api runs in a private subnet without a public IP, Postgres runs on RDS and is unreachable from the internet, and the api can still reach the registry through a NAT gateway.',
  ],
  build(random, now) {
    const project = newProject(12, 'The AWS way', random, now);
    const vpc = createPrivateNetwork('vpc', 'aws', project.graph, random);
    addNetwork(project.graph, vpc);
    const host = addServer(project, random, 'web-1', 'aws');
    attachHost(project.graph, host.id, vpc.id);
    allowPorts(host, 'cloudFirewall', [22, 80, 443, 5432], random);
    const caddy = addCaddy(project, random, { x: 60, y: 160 });
    const api = addApp(
      project,
      random,
      'api',
      { x: 380, y: 160 },
      { image: 'ghcr.io/acme/api:1.0' },
    );
    const postgres = addPostgres(project, random, { x: 700, y: 160 });
    routeTo(project, random, caddy, api, 'app.example.com');
    wire(project, random, api, postgres);
    deploy(project, caddy, host, [publishPort(80), publishPort(443)]);
    deploy(project, api, host);
    deploy(project, postgres, host);
    addZone(project, random, 'route53', [{ name: 'app', value: publicIp(host) }]);
    return project;
  },
  goals: [
    {
      id: 'through-alb',
      text: 'https://app.example.com reaches api through an ALB',
      keep: false,
      check: (graph) =>
        servedThroughLoadBalancer(graph, fromInternet('https://app.example.com'), {
          service: 'api',
        }),
    },
    {
      id: 'api-private',
      text: 'api runs in a private subnet on an instance without a public IP',
      keep: false,
      check: apiIsPrivate,
    },
    {
      id: 'rds',
      text: 'Postgres runs on RDS, unreachable from the internet, and api still reaches it',
      keep: false,
      check: databaseIsManaged,
    },
    {
      id: 'egress',
      text: 'api reaches https://registry-1.docker.io through a NAT gateway',
      keep: false,
      check: leavesThroughNat,
    },
    {
      id: 'site-up',
      text: 'https://app.example.com keeps reaching api',
      keep: true,
      check: (graph) => reaches(graph, fromInternet('https://app.example.com'), { service: 'api' }),
    },
  ],
  hints: [
    'Add an AWS ALB from the left panel: it lands in the public subnets of the VPC. In its inspector add a listener on port 443 with the certificate domain app.example.com, and add a target: the instance that will run api, port 3000. Its default security group already accepts 80 and 443 from anywhere.',
    'Add a new AWS server: it is not in the VPC yet. In its Networks tab click Join a network… and pick vpc, then choose Subnet private-a and switch Public IP off. Move api onto it and publish port 3000. In its Cloud Firewall allow 3000 from the source sg:alb, so only the load balancer can connect.',
    'Add AWS RDS and keep Publicly accessible off, so it stays in the private subnets. Move postgres onto it: the HOST variable of the database becomes the RDS endpoint, and the api variable follows. The default security group lets the VPC in on 5432.',
    'In the VPC inspector add a NAT gateway in a public subnet, and set the route of the private subnets to NAT gateway: without it, api cannot pull an image or call an API (trace https://registry-1.docker.io from api). Then change the app record in the example.com zone to a CNAME and pick the ALB in the "Point at a tunnel or ALB…" picker. Last, the old web-1 path (Caddy and the old route) can be deleted now that the ALB serves app.example.com; until then the Audit shows "caddy can\'t reach api", because api left web-1.',
  ],
  lessons: [
    {
      text: 'A public subnet is simply one whose route table sends 0.0.0.0/0 to an internet gateway. A public IP on an instance in a private subnet does nothing, because there is no way back.',
      docsUrl: AWS_DOCS.subnets,
    },
    {
      text: 'A security group can name another security group as its source (sg:alb here). The rule follows the instances, so you do not have to track their addresses, and nothing else in the VPC gets in.',
      docsUrl: AWS_DOCS.securityGroupRules,
    },
    {
      text: 'An ALB terminates TLS with a certificate for your domain, health-checks its targets and sends traffic only to healthy ones. It needs subnets in at least two availability zones.',
      docsUrl: AWS_DOCS.albListeners,
    },
    {
      text: 'A NAT gateway lets instances in private subnets start connections to the internet without being reachable from it. It lives in a public subnet and is billed per hour and per gigabyte.',
      docsUrl: AWS_DOCS.natGateway,
    },
    {
      text: 'An RDS endpoint resolves to a private address inside the VPC unless Publicly accessible is on. Keep databases private and reach them from the app, a bastion host or a VPN.',
      docsUrl: AWS_DOCS.rdsAccess,
    },
  ],
};
