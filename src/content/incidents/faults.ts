import { createDockerNetwork } from '../../engine/graph/factories';
import { attachHost } from '../../engine/graph/topology';
import { findService, hostOf } from '../../engine/missions/checks';
import type { AppNode, DatabaseNode, Host, InfraGraph, ProxyNode } from '../../engine/model/types';
import type { IncidentRootCause } from '../../engine/missions/types';
import type { HopLayer } from '../../engine/reachability/types';
import type { BaselineId } from './baselines';

export interface Fault {
  id: string;
  /** What the incident is called when this is its first fault. */
  title: string;
  /** The layer where the trace of the broken goal fails. */
  layer: HopLayer;
  baselines: readonly BaselineId[];
  /** Objects the fault changes; two faults sharing one never meet in an incident. */
  touches: readonly string[];
  apply(graph: InfraGraph): void;
  /** Only tests use it: proves the incident has a fix. */
  repair(graph: InfraGraph): void;
  /** From a nudge to almost the answer. */
  hints: readonly [string, string, string];
  rootCause: IncidentRootCause;
}

const ALL: readonly BaselineId[] = ['single-server', 'two-servers'];
const ONE: readonly BaselineId[] = ['single-server'];
const TWO: readonly BaselineId[] = ['two-servers'];

function app(graph: InfraGraph, name: string): AppNode {
  const node = findService(graph, name);
  if (node?.kind !== 'app') throw new Error(`Incident stack has no app ${name}`);
  return node;
}

function caddy(graph: InfraGraph): ProxyNode {
  const node = findService(graph, 'caddy');
  if (node?.kind !== 'proxy') throw new Error('Incident stack has no caddy');
  return node;
}

function postgres(graph: InfraGraph): DatabaseNode {
  const node = findService(graph, 'postgres');
  if (node?.kind !== 'database') throw new Error('Incident stack has no postgres');
  return node;
}

function hostRunning(graph: InfraGraph, name: string): Host {
  const node = findService(graph, name);
  const host = node === undefined ? undefined : hostOf(graph, node);
  if (host === undefined) throw new Error(`${name} is not deployed`);
  return host;
}

const rule = (id: string, port: number, source: string) => ({
  id,
  ports: { from: port, to: port },
  protocol: 'tcp' as const,
  source,
  description: `Port ${String(port)}`,
});

const DATABASE_URL_WITH_WRONG_HOST =
  'postgresql://${{postgres.POSTGRES_USER}}:${{postgres.POSTGRES_PASSWORD}}@db:5432/${{postgres.POSTGRES_DB}}';

function databaseUrl(graph: InfraGraph) {
  const variable = app(graph, 'api').variables.find(
    (candidate) => candidate.key === 'DATABASE_URL',
  );
  if (variable === undefined) throw new Error('api has no DATABASE_URL');
  return variable;
}

export const FAULTS: readonly Fault[] = [
  {
    id: 'web-listens-localhost',
    title: 'The site returns 502',
    layer: 'container',
    baselines: ALL,
    touches: ['web.listen'],
    apply(graph) {
      const listen = app(graph, 'web').listen[0];
      if (listen !== undefined) listen.address = '127.0.0.1';
    },
    repair(graph) {
      const listen = app(graph, 'web').listen[0];
      if (listen !== undefined) listen.address = '0.0.0.0';
    },
    hints: [
      'Trace https://app.example.com from the Internet and look at the last red hop.',
      'The request gets all the way to the web container and dies there. Check which address web listens on.',
      "web listens on 127.0.0.1:3000, which inside a container is the container itself. In web's Networking tab set the listen address to 0.0.0.0.",
    ],
    rootCause: {
      title: 'web listens on localhost only',
      explanation:
        "Inside a container 127.0.0.1 is the container itself. Docker delivers a proxied connection to the container's network interface, so a process bound to localhost never sees it and the proxy answers 502. Dev servers often default to localhost.",
      fix: 'Bind web to 0.0.0.0 (HOST=0.0.0.0, --host 0.0.0.0 or listen on all interfaces).',
      docsUrl: 'https://docs.docker.com/engine/network/',
    },
  },
  {
    id: 'route-wrong-port',
    title: 'The API answers 502',
    layer: 'container',
    baselines: ONE,
    touches: ['caddy.route.api'],
    apply(graph) {
      const target = app(graph, 'api');
      for (const route of caddy(graph).routes) {
        if (route.targetId === target.id) route.targetPort = 3000;
      }
    },
    repair(graph) {
      const target = app(graph, 'api');
      for (const route of caddy(graph).routes) {
        if (route.targetId === target.id) route.targetPort = 8080;
      }
    },
    hints: [
      'Trace https://api.example.com from the Internet. The firewall, DNS and the proxy listener all pass.',
      "Open caddy's Networking tab and compare the api.example.com route with the port api really listens on.",
      'The route sends api.example.com to port 3000, but api listens on 8080. Change the route target port to 8080.',
    ],
    rootCause: {
      title: 'The proxy route points at the wrong port',
      explanation:
        'A reverse proxy opens its own connection to the upstream address you gave it. When the port is not the one the app listens on, nothing answers and the proxy reports 502 Bad Gateway even though the app itself is healthy.',
      fix: 'Point the api.example.com route at the port api listens on (8080).',
      docsUrl: 'https://caddyserver.com/docs/caddyfile/directives/reverse_proxy',
    },
  },
  {
    id: 'https-rule-removed',
    title: 'The site is down',
    layer: 'cloud-firewall',
    baselines: ALL,
    touches: ['proxy-host.cloudFirewall.443'],
    apply(graph) {
      const { cloudFirewall } = hostRunning(graph, 'caddy');
      cloudFirewall.inbound = cloudFirewall.inbound.filter((r) => r.ports.from !== 443);
    },
    repair(graph) {
      hostRunning(graph, 'caddy').cloudFirewall.inbound.push(
        rule('incident-rule-443', 443, '0.0.0.0/0'),
      );
    },
    hints: [
      'Trace the site from the Internet. DNS resolves, so the problem is further along the path.',
      "The request never reaches the server. Look at the Cloud Firewall of the server that runs caddy and compare its rules with the port you're tracing.",
      'The Cloud Firewall has no rule for 443 any more. Add an inbound TCP rule for 443 from 0.0.0.0/0.',
    ],
    rootCause: {
      title: 'The HTTPS rule disappeared from the Cloud Firewall',
      explanation:
        'A cloud firewall denies everything that is not allowed, and it sits in front of the machine. Without a rule for 443 the SYN packets are dropped silently, so clients wait and see a timeout, not a refusal. A tidy-up or a Terraform apply that no longer lists the rule is a typical cause.',
      fix: 'Add an inbound TCP rule for port 443 from 0.0.0.0/0 to the Cloud Firewall.',
      docsUrl: 'https://docs.hetzner.com/cloud/firewalls/overview/',
    },
  },
  {
    id: 'dns-stale-ip',
    title: 'The domain points at a dead server',
    layer: 'routing',
    baselines: ALL,
    touches: ['dns.app'],
    apply(graph) {
      for (const zone of graph.dnsZones) {
        for (const record of zone.records) {
          if (record.name === 'app') record.value = '203.0.113.99';
        }
      }
    },
    repair(graph) {
      const { publicIp } = hostRunning(graph, 'caddy');
      for (const zone of graph.dnsZones) {
        for (const record of zone.records) {
          if (record.name === 'app' && publicIp !== null) record.value = publicIp;
        }
      }
    },
    hints: [
      'Trace https://app.example.com from the Internet and read the first hop after the client.',
      'The name resolves, but to which address? Compare the A record with the IP of the server that runs caddy.',
      'The app record still holds the address of a server that no longer exists. Change it to the current public IP of the caddy server.',
    ],
    rootCause: {
      title: 'The A record points at an old IP',
      explanation:
        'An A record is a literal address. When a server is rebuilt or replaced and gets a new IP, the record keeps the old one, and clients connect to an address nobody answers on until someone updates it (and the TTL expires).',
      fix: "Update the app A record to the server's current public IP, and lower the TTL before planned moves.",
      docsUrl:
        'https://developers.cloudflare.com/dns/manage-dns-records/reference/dns-record-types/',
    },
  },
  {
    id: 'proxy-443-unpublished',
    title: 'HTTPS refuses connections',
    layer: 'listener',
    baselines: ALL,
    touches: ['caddy.publish'],
    apply(graph) {
      const { placement } = caddy(graph);
      if (placement !== null)
        placement.publish = placement.publish.filter((p) => p.hostPort !== 443);
    },
    repair(graph) {
      caddy(graph).placement?.publish.push({
        hostAddress: '0.0.0.0',
        hostPort: 443,
        containerPort: 443,
        protocol: 'tcp',
      });
    },
    hints: [
      'Trace the site from the Internet. The firewall lets the request in, and it still fails.',
      "Look at caddy's Deploy tab: which ports does it publish on the server?",
      'Port 443 is not published, so nothing listens for HTTPS on the server. Publish 443 on 0.0.0.0 for caddy.',
    ],
    rootCause: {
      title: 'caddy no longer publishes port 443',
      explanation:
        'A container is only reachable from outside through a published port. If the 443 mapping is missing from the compose file, the port on the server has no listener and the connection is refused, even though the firewall is open and caddy itself is running.',
      fix: 'Publish 443 for caddy (443:443) next to 80.',
      docsUrl: 'https://docs.docker.com/engine/network/port-publishing/',
    },
  },
  {
    id: 'ufw-locks-ssh',
    title: 'SSH is locked out',
    layer: 'host-firewall',
    baselines: ALL,
    touches: ['proxy-host.hostFirewall'],
    apply(graph) {
      const { hostFirewall } = hostRunning(graph, 'caddy');
      hostFirewall.enabled = true;
      hostFirewall.inbound = [
        rule('incident-ufw-80', 80, '0.0.0.0/0'),
        rule('incident-ufw-443', 443, '0.0.0.0/0'),
      ];
    },
    repair(graph) {
      const { hostFirewall } = hostRunning(graph, 'caddy');
      hostFirewall.enabled = false;
      hostFirewall.inbound = [];
    },
    hints: [
      "The site still works, but you can't get a shell. Trace the SSH goal from your laptop.",
      'The Cloud Firewall allows 22. The next layer on the path is ufw on the server itself.',
      'ufw is enabled with rules for 80 and 443 only. Allow 22/tcp in ufw (or disable it, since the Cloud Firewall already filters).',
    ],
    rootCause: {
      title: 'ufw was enabled without allowing SSH',
      explanation:
        'Enabling ufw denies all inbound traffic that has no rule. Allowing only the web ports locks the administrator out. The site keeps working because Docker publishes ports through its own iptables rules, which ufw does not filter.',
      fix: 'Allow 22/tcp before enabling ufw (ufw allow OpenSSH), and use the provider console to get back in.',
      docsUrl: 'https://docs.docker.com/engine/network/packet-filtering-firewalls/',
    },
  },
  {
    id: 'ssh-old-office-ip',
    title: 'SSH times out',
    layer: 'cloud-firewall',
    baselines: ALL,
    touches: ['proxy-host.cloudFirewall.22'],
    apply(graph) {
      for (const r of hostRunning(graph, 'caddy').cloudFirewall.inbound) {
        if (r.ports.from === 22) r.source = '198.51.100.7/32';
      }
    },
    repair(graph) {
      for (const r of hostRunning(graph, 'caddy').cloudFirewall.inbound) {
        if (r.ports.from === 22) r.source = '0.0.0.0/0';
      }
    },
    hints: [
      'Trace the SSH goal from your laptop and read the hop that fails.',
      'There is an SSH rule in the Cloud Firewall, but look at who it allows.',
      'The 22 rule only allows 198.51.100.7/32, an old office address. Allow your own IP (or the addresses you really use) as the source.',
    ],
    rootCause: {
      title: 'SSH is restricted to an address you no longer have',
      explanation:
        'Limiting SSH to one source IP is good practice, but the rule is a literal address. After moving offices or changing ISP the rule keeps allowing the old address, and the new one gets a timeout.',
      fix: 'Update the source of the SSH rule to your current address, or use a VPN with a fixed exit IP.',
      docsUrl: 'https://docs.hetzner.com/cloud/firewalls/overview/',
    },
  },
  {
    id: 'db-url-wrong-host',
    title: 'The API lost its database',
    layer: 'dns',
    baselines: ALL,
    touches: ['api.databaseUrl'],
    apply(graph) {
      databaseUrl(graph).value = DATABASE_URL_WITH_WRONG_HOST;
    },
    repair(graph) {
      databaseUrl(graph).value = '${{postgres.DATABASE_URL}}';
    },
    hints: [
      'Trace the api to postgres connection from the api goal.',
      "The firewall and the network are fine; the name in api's DATABASE_URL has to resolve through Docker DNS.",
      'DATABASE_URL points at a host called db, but the container is named postgres. Use the postgres host name (or the ${{postgres.DATABASE_URL}} reference).',
    ],
    rootCause: {
      title: 'DATABASE_URL names a host that does not exist',
      explanation:
        "Containers find each other by service name through Docker's embedded DNS. A leftover name from an old setup (db) resolves to nothing, so the app fails with 'could not translate host name' while the database itself runs fine.",
      fix: 'Use the real service name, postgres, in DATABASE_URL.',
      docsUrl: 'https://docs.docker.com/compose/how-tos/networking/',
    },
  },
  {
    id: 'db-exposed',
    title: 'The database is open to the world',
    layer: 'docker-publish',
    baselines: ALL,
    touches: ['postgres.publish', 'db-host.cloudFirewall.5432'],
    apply(graph) {
      const database = postgres(graph);
      database.placement?.publish.push({
        hostAddress: '0.0.0.0',
        hostPort: 5432,
        containerPort: 5432,
        protocol: 'tcp',
      });
      hostRunning(graph, 'postgres').cloudFirewall.inbound.push(
        rule('incident-rule-5432', 5432, '0.0.0.0/0'),
      );
    },
    repair(graph) {
      const database = postgres(graph);
      if (database.placement !== null) {
        database.placement.publish = database.placement.publish.filter((p) => p.hostPort !== 5432);
      }
      const { cloudFirewall } = hostRunning(graph, 'postgres');
      cloudFirewall.inbound = cloudFirewall.inbound.filter((r) => r.ports.from !== 5432);
    },
    hints: [
      'Open the Audit tab and read what it says about postgres.',
      'There are two doors to 5432: the port publication of postgres and a rule in the Cloud Firewall of its server.',
      'Remove the 5432 publication from the postgres Deploy tab and delete the 5432 rule from the Cloud Firewall. api reaches it over the Docker network anyway.',
    ],
    rootCause: {
      title: 'PostgreSQL is published to the internet',
      explanation:
        'Someone published 5432 and opened it in the firewall to peek at the data. Databases facing the internet are found by scanners within minutes and brute-forced. Publishing is only needed for clients outside Docker, and api is not one.',
      fix: 'Unpublish 5432, drop the firewall rule, and use an SSH tunnel when you need to reach the database.',
      docsUrl: 'https://docs.docker.com/engine/network/port-publishing/',
    },
  },
  {
    id: 'network-split',
    title: 'The API cannot find its database',
    layer: 'docker-dns',
    baselines: ALL,
    touches: ['postgres.dockerNetwork'],
    apply(graph) {
      const database = postgres(graph);
      const host = hostRunning(graph, 'postgres');
      if (database.placement === null) return;
      const network = createDockerNetwork(host, { id: () => 'incident-backend', secret: () => '' });
      network.name = 'backend';
      host.dockerNetworks.push(network);
      database.placement.dockerNetworkIds = [network.id];
    },
    repair(graph) {
      const database = postgres(graph);
      const host = hostRunning(graph, 'postgres');
      const first = host.dockerNetworks[0];
      if (database.placement !== null && first !== undefined) {
        database.placement.dockerNetworkIds = [first.id];
      }
    },
    hints: [
      'Trace the api to postgres connection. Both containers run on the same server.',
      'Containers only see each other on a shared Docker network. Compare the networks of api and postgres.',
      'postgres sits on a network called backend while api is on default. Put them on one shared network.',
    ],
    rootCause: {
      title: 'api and postgres are on different Docker networks',
      explanation:
        'Docker DNS and routing work inside one network. Two containers on the same server but on different user-defined networks are isolated from each other, which is also the point of splitting networks, and a stray network option in a compose file breaks the link.',
      fix: 'Attach api and postgres to a shared network.',
      docsUrl: 'https://docs.docker.com/engine/network/',
    },
  },
  {
    id: 'private-publish-localhost',
    title: 'The API is unreachable from the proxy',
    layer: 'docker-dns',
    baselines: TWO,
    touches: ['api.publish'],
    apply(graph) {
      for (const publish of app(graph, 'api').placement?.publish ?? []) {
        if (publish.hostPort === 8080) publish.hostAddress = '127.0.0.1';
      }
    },
    repair(graph) {
      const host = hostRunning(graph, 'api');
      const address = host.interfaces[0]?.ip;
      for (const publish of app(graph, 'api').placement?.publish ?? []) {
        if (publish.hostPort === 8080 && address !== undefined) publish.hostAddress = address;
      }
    },
    hints: [
      'Trace https://api.example.com. The proxy is up and so is api; the break is between the two servers.',
      "Look at how api's port 8080 is published on app-1.",
      "8080 is published on 127.0.0.1, which only app-1 itself can reach. Publish it on app-1's private IP so edge-1 can connect.",
    ],
    rootCause: {
      title: 'api is published on localhost only',
      explanation:
        "A publish address of 127.0.0.1 makes the port visible only on that server. A proxy on another machine reaches the upstream over the private network, so the port has to be published on the server's private address.",
      fix: "Publish 8080 on app-1's private IP (never on 0.0.0.0, which would also open it publicly).",
      docsUrl: 'https://docs.docker.com/engine/network/port-publishing/',
    },
  },
  {
    id: 'host-left-network',
    title: 'The API vanished from the private network',
    layer: 'docker-dns',
    baselines: TWO,
    touches: ['api.publish', 'app-host.network'],
    apply(graph) {
      const host = hostRunning(graph, 'api');
      host.interfaces = [];
    },
    repair(graph) {
      const host = hostRunning(graph, 'api');
      const [network] = graph.networks;
      if (network !== undefined) attachHost(graph, host.id, network.id);
    },
    hints: [
      'Trace https://api.example.com. The proxy tries to reach api on a private address.',
      "Open app-1's Networks tab. Is the server still in the private network?",
      'app-1 was removed from the private network, so the address api is published on no longer exists. Join app-1 to the network again.',
    ],
    rootCause: {
      title: 'app-1 was detached from the private network',
      explanation:
        'The private address belongs to the network interface. When a server leaves the network (or the network is recreated) the address disappears, and a container published on it fails to start, so the proxy has nothing to connect to.',
      fix: 'Re-attach app-1 to the private network and check the publish address matches its new IP.',
      docsUrl: 'https://docs.hetzner.com/networking/networks/overview/',
    },
  },
];

export const faultById = (id: string): Fault | undefined => FAULTS.find((fault) => fault.id === id);
