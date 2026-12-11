import {
  addApp,
  addCaddy,
  addServer,
  addZone,
  allowPorts,
  deploy,
  fromInternet,
  LAPTOP_IP,
  newProject,
  publicIp,
  publishPort,
  routeTo,
  sshGoal,
} from './builders';
import { blockedByFirewall, servedThroughTunnel, withPublicIp } from '../../engine/missions/checks';
import type { Mission } from '../../engine/missions/types';

export const zeroOpenPorts: Mission = {
  id: 'zero-open-ports',
  number: 13,
  title: 'Zero open ports',
  tagline: 'Let the server dial out instead of listening.',
  topics: ['Cloudflare Tunnel', 'cloudflared', 'Outbound connections'],
  brief: [
    'https://app.example.com is proxied by Cloudflare, but the origin still listens: web-1 (203.0.113.2) has ports 80 and 443 open to the world so that Cloudflare can connect. Every open port is something to patch, scan and defend.',
    'A Cloudflare Tunnel turns this around. A small connector called cloudflared runs next to your app and opens an outbound connection to Cloudflare. Visitors reach the site through that connection, so the server needs no inbound web port at all.',
    'Goal: https://app.example.com is served through a tunnel, https://203.0.113.2/ and http://203.0.113.2/ are stopped by the firewall, and SSH from your laptop keeps working.',
  ],
  build(random, now) {
    const project = newProject(13, 'Zero open ports', random, now);
    const host = addServer(project, random, 'web-1');
    allowPorts(host, 'cloudFirewall', [80, 443], random);
    allowPorts(host, 'cloudFirewall', [22], random, `${LAPTOP_IP}/32`);
    const caddy = addCaddy(project, random, { x: 60, y: 160 });
    const hello = addApp(
      project,
      random,
      'hello',
      { x: 380, y: 160 },
      { image: 'ghcr.io/acme/hello:1.0' },
    );
    routeTo(project, random, caddy, hello, 'app.example.com');
    deploy(project, caddy, host, [publishPort(80), publishPort(443)]);
    deploy(project, hello, host);
    addZone(project, random, 'cloudflare', [{ name: 'app', value: publicIp(host) }]);
    const [zone] = project.graph.dnsZones;
    const record = zone?.records[0];
    if (record === undefined) throw new Error('Expected the app record');
    record.proxied = true;
    return project;
  },
  goals: [
    {
      id: 'through-tunnel',
      text: 'https://app.example.com is served through a Cloudflare Tunnel',
      keep: false,
      check: (graph) =>
        servedThroughTunnel(graph, fromInternet('https://app.example.com'), { service: 'hello' }),
    },
    {
      id: 'https-closed',
      text: 'https://203.0.113.2/ is stopped by the firewall',
      keep: false,
      check: (graph) =>
        withPublicIp(graph, 'web-1', (ip) =>
          blockedByFirewall(graph, fromInternet(`https://${ip}/`)),
        ),
    },
    {
      id: 'http-closed',
      text: 'http://203.0.113.2/ is stopped by the firewall',
      keep: false,
      check: (graph) =>
        withPublicIp(graph, 'web-1', (ip) =>
          blockedByFirewall(graph, fromInternet(`http://${ip}/`)),
        ),
    },
    sshGoal('web-1'),
  ],
  hints: [
    "In the left panel add a Cloudflare Tunnel (a cloudflared connector) and deploy it on web-1. Don't publish any port for it: it connects outward.",
    'Open cloudflared > Ingress rules, click Add ingress rule and set Hostname to app.example.com and Service to hello (with the Service port it listens on). It is the tunnel version of a proxy route.',
    'In the example.com zone, edit the app record: make it a CNAME and choose the tunnel in the "Point at a tunnel or ALB…" picker (the value becomes <id>.cfargotunnel.com), and keep Proxied on. Then trace https://app.example.com: a Tunnel hop says no inbound port is opened.',
    'Now delete the HTTP 80 and HTTPS 443 rules in web-1 > Firewall > Cloud Firewall. Trace https://203.0.113.2/ and http://203.0.113.2/: both stop at the firewall, and the site still works. Keep the SSH rule.',
  ],
  lessons: [
    {
      text: 'cloudflared opens outbound connections to Cloudflare and keeps them open. Requests travel back over them, so a firewall that allows no inbound web traffic does not get in the way.',
      docsUrl: 'https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/',
    },
    {
      text: 'A tunnel is addressed as <tunnel id>.cfargotunnel.com. You point a proxied CNAME record at it; the address is not meant to be opened directly.',
      docsUrl:
        'https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/routing-to-tunnel/dns/',
    },
    {
      text: 'The ingress rules of cloudflared decide which hostname goes to which local service; the last rule is a catch-all that answers 404. Without a connector running you see Error 1033.',
      docsUrl:
        'https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/configure-tunnels/cloudflared-parameters/',
    },
    {
      text: 'The tunnel replaces the open web ports, not the rest of your hardening. WAF rules and cache still apply at the edge, and SSH still needs its own rule or another private way in.',
      docsUrl: 'https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/',
    },
  ],
};
