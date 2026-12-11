import {
  addWebServerWithHello,
  addZone,
  fromInternet,
  newProject,
  publicIp,
  publishPort,
  sshGoal,
} from './builders';
import { blocked, reaches, withPublicIp } from '../../engine/missions/checks';
import type { Mission } from '../../engine/missions/types';

export const reverseProxy: Mission = {
  id: 'reverse-proxy',
  number: 3,
  title: 'Put a proxy in front',
  tagline: 'A real domain, HTTPS, and no port number.',
  topics: ['Caddy', 'Automatic HTTPS', 'Docker network'],
  brief: [
    'hello is live on http://203.0.113.2:3000, but nobody wants to type a port, and the browser warns about plain HTTP. You own example.com, and app.example.com already points at web-1. What is missing is a reverse proxy: one container that listens on 80 and 443, gets a certificate on its own, and forwards requests to your apps by Host name.',
    'Add Caddy from the Proxy section of the left panel and put it on web-1. Caddy talks to hello over the Docker network by its service name (hello:3000), so hello does not need a published port for that any more.',
    'Goal: https://app.example.com opens hello. Once the proxy works, the old side door has to go: http://203.0.113.2:3000 must be closed to the internet. SSH keeps working.',
  ],
  build(random, now) {
    const project = newProject(3, 'Put a proxy in front', random, now);
    const { host } = addWebServerWithHello(project, random, {
      ports: [22, 3000],
      publish: [publishPort(3000)],
      listenAddress: '0.0.0.0',
    });
    addZone(project, random, 'hetzner-dns', [{ name: 'app', value: publicIp(host) }]);
    return project;
  },
  goals: [
    {
      id: 'https-works',
      text: 'https://app.example.com reaches hello',
      keep: false,
      check: (graph) =>
        reaches(graph, fromInternet('https://app.example.com'), { service: 'hello' }),
    },
    {
      id: 'side-door-closed',
      text: 'http://203.0.113.2:3000 is closed to the internet',
      keep: false,
      check: (graph) =>
        withPublicIp(graph, 'web-1', (ip) => blocked(graph, fromInternet(`http://${ip}:3000`))),
    },
    sshGoal('web-1'),
  ],
  hints: [
    'Trace https://app.example.com from the Internet. DNS is fine (the record exists), and the request dies at the Cloud Firewall: 443 is not open.',
    'From the left panel add Caddy (Proxy section). In its Deploy tab choose web-1 as the Server and publish 80 and 443 on 0.0.0.0. Then open web-1 > Firewall > Cloud Firewall and add the HTTP 80 and HTTPS 443 rules.',
    "Open Caddy's Networking tab and add a route: host app.example.com, target hello, target port 3000. Caddy and hello must share a Docker network; services placed on one server join its default network automatically.",
    'To close the side door, remove the 3000 publication in the hello Deploy tab (hello does not need it any more), or delete the 3000 rule in the Cloud Firewall. Trace both URLs: https://app.example.com green, http://203.0.113.2:3000 red.',
  ],
  lessons: [
    {
      text: 'Caddy obtains and renews HTTPS certificates automatically for every site name it serves. For that it needs to be reachable on ports 80 and 443 from the internet.',
      docsUrl: 'https://caddyserver.com/docs/automatic-https',
    },
    {
      text: 'A reverse proxy picks an upstream by the Host header and the path, then opens its own connection to it. One server and one IP can serve many domains this way.',
      docsUrl: 'https://caddyserver.com/docs/caddyfile/directives/reverse_proxy',
    },
    {
      text: 'Containers on the same Docker network resolve each other by service name, so the proxy reaches hello:3000 without any published port.',
      docsUrl: 'https://docs.docker.com/compose/how-tos/networking/',
    },
    {
      text: "A published port is a public door. Once a proxy fronts an app, unpublish the app's own port, or bind it to 127.0.0.1 with -p 127.0.0.1:3000:3000 if you still need it from the server.",
      docsUrl: 'https://docs.docker.com/engine/network/port-publishing/',
    },
    {
      text: 'An A record maps a name to an IPv4 address. The record is a literal: if the server gets a new IP, the record keeps pointing at the old one.',
      docsUrl:
        'https://developers.cloudflare.com/dns/manage-dns-records/reference/dns-record-types/',
    },
  ],
};
