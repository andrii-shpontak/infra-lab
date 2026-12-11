import {
  addApp,
  addCaddy,
  addServer,
  addZone,
  allowPorts,
  deploy,
  fromInternet,
  newProject,
  publicIp,
  publishPort,
  routeTo,
  sshGoal,
} from './builders';
import {
  blockedByFirewall,
  cloudflareSetting,
  servedThroughCloudflare,
  withPublicIp,
} from '../../engine/missions/checks';
import type { Mission } from '../../engine/missions/types';

export const cloudflareFront: Mission = {
  id: 'cloudflare-front',
  number: 8,
  title: 'Cloudflare in front',
  tagline: 'Hide the origin behind the proxy.',
  topics: ['Cloudflare proxy', 'Origin lockdown', 'Firewall ranges', 'SSL/TLS modes'],
  brief: [
    'https://app.example.com works, but every visitor connects straight to web-1 (203.0.113.2). Anyone who finds that address can scan it, flood it, or skip your DNS entirely. You want Cloudflare in front: it answers visitors from its own edge, soaks up junk traffic, and only forwards real requests to your server.',
    "There is a catch. Putting the DNS record behind Cloudflare is one click, but if the Cloud Firewall still lets the whole internet into ports 80 and 443, an attacker just connects to 203.0.113.2 directly and Cloudflare never sees them. The origin must accept web traffic from Cloudflare's IP ranges only. Finally, the Cloudflare-to-origin connection must be encrypted and verified, and visitors who type http:// should be sent to https:// at the edge.",
    'Goal: https://app.example.com goes through Cloudflare, https://203.0.113.2/ is stopped by the firewall, the zone uses Full (strict) with Always Use HTTPS, and SSH from your laptop keeps working.',
  ],
  build(random, now) {
    const project = newProject(8, 'Cloudflare in front', random, now);
    const host = addServer(project, random, 'web-1');
    allowPorts(host, 'cloudFirewall', [22, 80, 443], random);
    const caddy = addCaddy(project, random, { x: 60, y: 160 });
    const hello = addApp(
      project,
      random,
      'hello',
      { x: 380, y: 160 },
      {
        image: 'ghcr.io/acme/hello:1.0',
      },
    );
    routeTo(project, random, caddy, hello, 'app.example.com');
    deploy(project, caddy, host, [publishPort(80), publishPort(443)]);
    deploy(project, hello, host);
    addZone(project, random, 'cloudflare', [{ name: 'app', value: publicIp(host) }]);
    return project;
  },
  goals: [
    {
      id: 'through-cloudflare',
      text: 'https://app.example.com is served through Cloudflare',
      keep: false,
      check: (graph) =>
        servedThroughCloudflare(graph, fromInternet('https://app.example.com'), {
          service: 'hello',
        }),
    },
    {
      id: 'origin-closed',
      text: 'https://203.0.113.2/ is stopped by the firewall for everyone but Cloudflare',
      keep: false,
      check: (graph) =>
        withPublicIp(graph, 'web-1', (ip) =>
          blockedByFirewall(graph, fromInternet(`https://${ip}/`)),
        ),
    },
    {
      id: 'full-strict',
      text: 'The SSL/TLS mode of example.com is Full (strict)',
      keep: false,
      check: (graph) =>
        cloudflareSetting(graph, 'example.com', (settings) =>
          settings.sslMode === 'strict'
            ? null
            : 'The SSL/TLS mode is not Full (strict): Cloudflare does not verify the certificate of the origin.',
        ),
    },
    {
      id: 'always-https',
      text: 'Always Use HTTPS is on for example.com',
      keep: false,
      check: (graph) =>
        cloudflareSetting(graph, 'example.com', (settings) =>
          settings.alwaysUseHttps
            ? null
            : 'Always Use HTTPS is off: http:// requests are passed on instead of being redirected at the edge.',
        ),
    },
    sshGoal('web-1'),
  ],
  hints: [
    "Open the example.com zone (Records) and switch Proxied on for the app record. Trace https://app.example.com from the Internet: a new Cloudflare hop appears, and the request now reaches web-1 from Cloudflare's addresses.",
    'Now trace https://203.0.113.2/ from the Internet. The firewall lets it through, and Caddy answers because anyone can open the port. In web-1 > Firewall > Cloud Firewall, delete the HTTP 80 and HTTPS 443 rules that allow 0.0.0.0/0, then click Allow Cloudflare IPs… under the rules for 443. Leave the SSH rule alone.',
    'Open the example.com zone, then its Cloudflare tab → SSL/TLS, and choose Full (strict): Cloudflare then checks the certificate of the origin. Caddy gets a public certificate on its own, so the check passes. Try Flexible to see why it is wrong: Cloudflare then connects over plain http on port 80, which your firewall closes (Error 522). With port 80 open, Caddy would redirect to https and the browser would give up with ERR_TOO_MANY_REDIRECTS.',
    'Switch Always Use HTTPS on in the same zone, then trace http://app.example.com: Cloudflare answers 301 at the edge and the request continues over https. Port 80 can stay closed on the origin.',
  ],
  lessons: [
    {
      text: "A proxied (orange cloud) DNS record answers with Cloudflare's own addresses, and Cloudflare opens a separate connection to your origin. A DNS-only (grey cloud) record sends visitors straight to your IP.",
      docsUrl: 'https://developers.cloudflare.com/dns/proxy-status/',
    },
    {
      text: "Requests that come through Cloudflare originate from its published IP ranges. Allow only those on the origin's web ports, and refresh the list when Cloudflare updates it.",
      docsUrl: 'https://www.cloudflare.com/ips/',
    },
    {
      text: 'IP allow-lists stop direct connections but not other Cloudflare customers. Authenticated Origin Pulls adds a client certificate so only your zone can talk to the origin.',
      docsUrl:
        'https://developers.cloudflare.com/ssl/origin-configuration/authenticated-origin-pull/',
    },
    {
      text: 'Flexible encrypts only the visitor leg. Full encrypts both but accepts any certificate; Full (strict) accepts only a trusted one or a Cloudflare Origin CA certificate. A bad origin certificate shows up as Error 525 or 526.',
      docsUrl: 'https://developers.cloudflare.com/ssl/origin-configuration/ssl-modes/',
    },
    {
      text: "When Cloudflare can't reach the origin you see Error 522 (connection timed out), and the cause is usually a firewall that drops Cloudflare's ranges.",
      docsUrl:
        'https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-522/',
    },
  ],
};
