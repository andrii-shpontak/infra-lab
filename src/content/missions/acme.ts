import {
  addApp,
  addNginx,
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
import { auditClean, findService, hostOf, reaches } from '../../engine/missions/checks';
import type { GoalResult, Mission } from '../../engine/missions/types';

/** Not a server of the project: the record resolves, but nobody there answers. */
const OLD_SERVER_IP = '198.51.100.77';

const ok: GoalResult = { done: true, detail: null, trace: null };

export const acme: Mission = {
  id: 'certificate-wont-issue',
  number: 17,
  title: "Certificate won't issue",
  tagline: "HTTPS-only, yet Let's Encrypt can't validate the name.",
  topics: ['HTTP-01 and TLS-ALPN-01', 'DNS before certificates', 'Rate limits', 'Cloudflare'],
  brief: [
    'https://shop.example.com has to go live today. web-1 (203.0.113.2) runs nginx with Let\'s Encrypt (certbot) and the shop app. "We only serve HTTPS", said the firewall owner, so the Cloud Firewall lets in 22 and 443 and nothing else.',
    "The certificate never arrives, so nginx can't even start the site. Read the error Let's Encrypt reports (the trace and the audit show it) and fix what stops the validation. Let https://shop.example.com reaching shop be the final proof.",
  ],
  build(random, now) {
    const project = newProject(17, "Certificate won't issue", random, now);
    const host = addServer(project, random, 'web-1');
    allowPorts(host, 'cloudFirewall', [22, 443], random);
    const nginx = addNginx(project, random, { x: 60, y: 200 });
    nginx.tls = 'auto';
    const shop = addApp(
      project,
      random,
      'shop',
      { x: 380, y: 200 },
      { image: 'ghcr.io/acme/shop:2.0' },
    );
    routeTo(project, random, nginx, shop, 'shop.example.com');
    deploy(project, nginx, host, [publishPort(80), publishPort(443)]);
    deploy(project, shop, host);
    addZone(project, random, 'hetzner-dns', [{ name: 'shop', value: OLD_SERVER_IP }]);
    return project;
  },
  goals: [
    {
      id: 'site-up',
      text: 'https://shop.example.com reaches shop',
      keep: false,
      check: (graph) =>
        reaches(graph, fromInternet('https://shop.example.com'), { service: 'shop' }),
    },
    {
      id: 'certificate-issued',
      text: "Let's Encrypt can validate shop.example.com (no certificate error in the audit)",
      keep: false,
      check: (graph) => auditClean(graph, ['acme-cannot-validate'], { service: 'nginx' }),
    },
    sshGoal('web-1'),
    {
      id: 'stack-deployed',
      text: 'nginx and shop are still deployed on web-1',
      keep: true,
      check(graph) {
        for (const name of ['nginx', 'shop']) {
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
    "Open the Audit tab or trace https://shop.example.com from the internet. The error comes from Let's Encrypt itself: it timed out connecting to 198.51.100.77. That is the address the shop record holds, and no server of yours has it.",
    'Click the example.com zone and set "Record value" of the shop A record to 203.0.113.2 (or pick web-1 under "Use a server IP…"). The error is still a timeout, but now web-1 is the one that does not answer: something filters the port Let\'s Encrypt uses.',
    'certbot proves control of the name with HTTP-01: Let\'s Encrypt connects to port 80, even when the site itself is HTTPS-only. Select web-1, open Firewall, and in the Cloud Firewall section click "HTTP 80". Keep 22 and 443.',
    'Trace https://shop.example.com again: nginx has its certificate and the request reaches shop. A Caddy proxy would have survived with only 443 open, because it also speaks TLS-ALPN-01, and behind a proxied Cloudflare record the edge holds the certificate instead.',
  ],
  lessons: [
    {
      text: "HTTP-01 needs port 80 open from the whole internet, even for an HTTPS-only site: Let's Encrypt validates by fetching /.well-known/acme-challenge/ over plain HTTP. TLS-ALPN-01 does the same on 443 and is what lets Caddy work with port 80 closed.",
      docsUrl: 'https://letsencrypt.org/docs/challenge-types/',
    },
    {
      text: "DNS must point at this server before the certificate is requested. Let's Encrypt resolves the name itself, so a record that is missing or stale (an old server's address) fails the validation no matter how the server is configured.",
      docsUrl: 'https://letsencrypt.org/docs/challenge-types/',
    },
    {
      text: 'Caddy requests and renews certificates on its own and tries both challenge types; nginx needs certbot with a certificate file on disk, and without that file nginx does not start the HTTPS site at all.',
      docsUrl: 'https://caddyserver.com/docs/automatic-https',
    },
    {
      text: "Let's Encrypt limits failed validations and duplicate certificates (5 identical ones per week). While experimenting, use the staging CA, which has far higher limits, and switch to production once the validation passes. Behind a proxied Cloudflare record the edge holds the public certificate, so the origin can use a Cloudflare Origin CA certificate instead of Let's Encrypt.",
      docsUrl: 'https://letsencrypt.org/docs/rate-limits/',
    },
    {
      text: 'certbot has its own guide to the challenge types, webroot and standalone modes, and renewal.',
      docsUrl: 'https://eff-certbot.readthedocs.io/en/stable/using.html',
    },
  ],
};
