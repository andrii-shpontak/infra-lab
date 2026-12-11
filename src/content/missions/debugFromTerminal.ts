import {
  addApp,
  addCaddy,
  addServer,
  addZone,
  allowPorts,
  deploy,
  fromInternet,
  newProject,
  publishPort,
  routeTo,
  sshGoal,
} from './builders';
import {
  dependencyWorks,
  findService,
  hostOf,
  reaches,
  withPublicIp,
} from '../../engine/missions/checks';
import type { GoalResult, Mission } from '../../engine/missions/types';
import { trace } from '../../engine/reachability/trace';

/** Not a server of the project, so a record pointing here resolves but nobody answers. */
const STALE_IP = '198.51.100.77';
const WRONG_PORT = 8080;

const ok: GoalResult = { done: true, detail: null, trace: null };

export const debugFromTerminal: Mission = {
  id: 'debug-from-terminal',
  number: 16,
  title: 'Debug it like on a real server',
  tagline: 'The site is down. Find out why before you touch anything.',
  topics: ['dig and curl -v', 'Cloud firewall vs ufw', 'ss and docker ps', 'Caddyfile'],
  brief: [
    'https://app.example.com is down. A colleague moved things around last night and left no notes. web-1 (203.0.113.2) runs Caddy and api, and from outside nothing answers.',
    'Do what you would do on a real server: investigate first, touch nothing yet. Open the Terminal tab in the bottom panel and pick your laptop or web-1 in the host list. Every failing command prints a "# why:" line and a "Show in trace" button.',
    'There is more than one fault, and each hides behind the one before it. Fix them one at a time, and let https://app.example.com reaching api be the final proof.',
  ],
  build(random, now) {
    const project = newProject(16, 'Debug it like on a real server', random, now);
    const host = addServer(project, random, 'web-1');
    allowPorts(host, 'hostFirewall', [22, 80, 443], random);
    allowPorts(host, 'cloudFirewall', [22, 80], random);
    const caddy = addCaddy(project, random, { x: 60, y: 200 });
    const api = addApp(
      project,
      random,
      'api',
      { x: 380, y: 200 },
      { image: 'ghcr.io/acme/api:1.4' },
    );
    routeTo(project, random, caddy, api, 'app.example.com');
    const [route] = caddy.routes;
    if (route === undefined) throw new Error('Expected a route');
    route.targetPort = WRONG_PORT;
    deploy(project, caddy, host, [publishPort(80), publishPort(443)]);
    deploy(project, api, host);
    addZone(project, random, 'hetzner-dns', [{ name: 'app', value: STALE_IP }]);
    return project;
  },
  goals: [
    {
      id: 'dns-fixed',
      text: 'app.example.com resolves to web-1 (203.0.113.2)',
      keep: false,
      check: (graph) =>
        withPublicIp(graph, 'web-1', (ip) => {
          const record = graph.dnsZones
            .filter((zone) => zone.domain === 'example.com')
            .flatMap((zone) => zone.records)
            .find((candidate) => candidate.name === 'app' && candidate.type === 'A');
          if (record?.value === ip) return ok;
          return {
            done: false,
            detail:
              record === undefined
                ? 'example.com has no A record for app.'
                : `app.example.com resolves to ${record.value}, and no server of yours has that address.`,
            trace: fromInternet('https://app.example.com'),
          };
        }),
    },
    {
      id: 'firewall-fixed',
      text: "web-1's Cloud Firewall lets 443 through (tcp://203.0.113.2:443)",
      keep: false,
      check: (graph) =>
        withPublicIp(graph, 'web-1', (ip) => {
          const request = fromInternet(`tcp://${ip}:443`);
          const result = trace(graph, request);
          if (result.outcome.kind === 'reached') return { ...ok, trace: request };
          const failed = result.hops.filter((hop) => hop.status === 'fail').at(-1);
          return {
            done: false,
            detail: failed?.title ?? 'Port 443 does not answer.',
            trace: request,
          };
        }),
    },
    {
      id: 'route-fixed',
      text: 'Caddy forwards app.example.com to the port api really listens on',
      keep: false,
      check: (graph) => dependencyWorks(graph, { service: 'caddy' }, { service: 'api' }),
    },
    {
      id: 'site-up',
      text: 'https://app.example.com reaches api',
      keep: false,
      check: (graph) => reaches(graph, fromInternet('https://app.example.com'), { service: 'api' }),
    },
    sshGoal('web-1'),
    {
      id: 'stack-deployed',
      text: 'Caddy and api are still deployed on web-1',
      keep: true,
      check(graph) {
        for (const name of ['caddy', 'api']) {
          const node = findService(graph, name);
          if (node === undefined)
            return { done: false, detail: `${name} was deleted.`, trace: null };
          if (hostOf(graph, node)?.name !== 'web-1') {
            return { done: false, detail: `${name} is not deployed on web-1.`, trace: null };
          }
        }
        return ok;
      },
    },
  ],
  hints: [
    'Start from the outside. In the Terminal tab, with "my laptop" selected, run "dig app.example.com +short" and compare the answer with the address web-1 really has (203.0.113.2). Then "curl -v https://app.example.com" and read the "# why:" line.',
    'DNS first: click the example.com zone on the canvas and set "Record value" of the app A record to 203.0.113.2 (or pick web-1 under "Use a server IP…"). Run dig again. Now curl -v times out on port 443. Switch the host to web-1 and run "ufw status verbose": 443 is allowed there, so the block sits outside the server. Select web-1, open Firewall, and in the Cloud Firewall section click "HTTPS 443".',
    'Now the request reaches the server and Caddy answers with an error. On web-1 run "ss -tlnp" (Docker publishes only 80 and 443) and "docker ps" (api exposes 3000/tcp). Then "cat /etc/caddy/Caddyfile" shows where Caddy sends app.example.com: a different port.',
    'Select caddy, open Networking and set "Target port" of the app.example.com route to 3000. Run "curl -v https://app.example.com" once more, and check that the Trace panel agrees.',
  ],
  lessons: [
    {
      text: 'Debug from the outside in: resolve the name, connect to the address, then look at what the server does with the request. dig and curl -v show the first two without any access to the server.',
      docsUrl: 'https://curl.se/docs/manpage.html',
    },
    {
      text: 'A DNS record is a literal. A stale A record sends every visitor to an address that is not yours, and dig shows it in one line.',
      docsUrl:
        'https://developers.cloudflare.com/dns/manage-dns-records/reference/dns-record-types/',
    },
    {
      text: 'A timeout with a healthy server usually means a firewall outside it. ufw status verbose only describes the server, and Docker-published ports bypass ufw anyway. A cloud firewall filters before packets arrive.',
      docsUrl: 'https://docs.hetzner.com/cloud/firewalls/overview/',
    },
    {
      text: 'A reverse proxy upstream is a host and a port. When the port does not match what the app listens on, the proxy answers 502 Bad Gateway. ss -tlnp and docker ps tell you the real port.',
      docsUrl: 'https://caddyserver.com/docs/caddyfile/directives/reverse_proxy',
    },
  ],
};
