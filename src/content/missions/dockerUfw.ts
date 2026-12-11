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
} from './builders';
import {
  auditClean,
  blocked,
  findService,
  reaches,
  withPublicIp,
} from '../../engine/missions/checks';
import type { Mission } from '../../engine/missions/types';

export const dockerUfw: Mission = {
  id: 'docker-ufw',
  number: 5,
  title: 'Docker ignores ufw',
  tagline: "ufw says it's closed. It isn't.",
  topics: ['ufw', 'Docker iptables', 'Cloud firewall'],
  brief: [
    'web-1 (203.0.113.2) runs Caddy, api and a small admin panel on port 8080, a tool meant for you alone. You have no cloud firewall on this server. Instead you enabled ufw and allowed only 22, 80 and 443. ufw status confirms that 8080 is not on the list.',
    "A colleague just sent you a screenshot of http://203.0.113.2:8080 anyway: your admin login, open to the world. Docker writes its own iptables rules, and a published port is matched by them before ufw's rules are even consulted. ufw says closed, the port is open.",
    'Close 8080 to the internet. The admin panel must stay deployed and the site, https://app.example.com, must keep serving api.',
  ],
  build(random, now) {
    const project = newProject(5, 'Docker ignores ufw', random, now);
    const host = addServer(project, random, 'web-1');
    allowPorts(host, 'hostFirewall', [22, 80, 443], random);
    const caddy = addCaddy(project, random, { x: 60, y: 200 });
    const api = addApp(
      project,
      random,
      'api',
      { x: 380, y: 120 },
      {
        image: 'ghcr.io/acme/api:1.4',
      },
    );
    const admin = addApp(
      project,
      random,
      'admin',
      { x: 380, y: 300 },
      {
        image: 'ghcr.io/acme/admin:2.0',
        listen: [{ address: '0.0.0.0', port: 8080, protocol: 'http' }],
      },
    );
    routeTo(project, random, caddy, api, 'app.example.com');
    deploy(project, caddy, host, [publishPort(80), publishPort(443)]);
    deploy(project, api, host);
    deploy(project, admin, host, [publishPort(8080)]);
    addZone(project, random, 'hetzner-dns', [{ name: 'app', value: publicIp(host) }]);
    return project;
  },
  goals: [
    {
      id: 'admin-closed',
      text: 'http://203.0.113.2:8080 is closed to the internet',
      keep: false,
      check: (graph) =>
        withPublicIp(graph, 'web-1', (ip) => blocked(graph, fromInternet(`http://${ip}:8080`))),
    },
    {
      id: 'audit-clean',
      text: 'The audit no longer reports "Docker bypasses ufw"',
      keep: false,
      check: (graph) => auditClean(graph, ['docker-bypasses-ufw']),
    },
    {
      id: 'site-up',
      text: 'https://app.example.com still reaches api',
      keep: true,
      check: (graph) => reaches(graph, fromInternet('https://app.example.com'), { service: 'api' }),
    },
    {
      id: 'admin-deployed',
      text: 'admin is still deployed on a server',
      keep: true,
      check: (graph) => {
        const admin = findService(graph, 'admin');
        if (admin === undefined) return { done: false, detail: 'admin was deleted.', trace: null };
        return admin.placement === null
          ? { done: false, detail: 'admin is not deployed on any server.', trace: null }
          : { done: true, detail: null, trace: null };
      },
    },
  ],
  hints: [
    'Trace http://203.0.113.2:8080 from the Internet. The ufw hop is amber, not red: "ufw doesn\'t allow 8080/tcp, but Docker does". The Audit tab has the same warning, "Docker bypasses ufw".',
    "ufw can't close a port that Docker publishes. To close it, either change where the port is published or put a firewall outside the server, where Docker's rules can't reach.",
    "Option A: in admin's Deploy tab, change the Host address of the 8080 publication to 127.0.0.1, so only the server itself can connect (and you, through an SSH tunnel). Option B: remove the publication altogether.",
    "Option C: enable web-1's Cloud Firewall (Firewall tab) and allow only 22, 80 and 443. It filters before packets reach the server, so Docker can't bypass it. Don't forget 80 and 443, or the site goes down.",
  ],
  lessons: [
    {
      text: 'Docker inserts its own iptables rules for published ports, and packets for them skip the INPUT chain where ufw lives. A ufw deny rule does not apply to them.',
      docsUrl: 'https://docs.docker.com/engine/network/packet-filtering-firewalls/#docker-and-ufw',
    },
    {
      text: 'Publish on 127.0.0.1 (-p 127.0.0.1:8080:8080) when only the server itself should connect. The same publication then stops being a public door.',
      docsUrl: 'https://docs.docker.com/engine/network/port-publishing/',
    },
    {
      text: 'A firewall outside the server, such as a Hetzner Cloud Firewall, filters traffic before it reaches Docker, so it cannot be bypassed from the inside.',
      docsUrl: 'https://docs.hetzner.com/cloud/firewalls/overview/',
    },
    {
      text: 'ufw still guards everything Docker does not publish, such as SSH. Keep it, and remember what it does not cover.',
      docsUrl: 'https://manpages.ubuntu.com/manpages/noble/en/man8/ufw.8.html',
    },
  ],
};
