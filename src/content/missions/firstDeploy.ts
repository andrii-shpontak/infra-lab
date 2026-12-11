import { fromInternet, newProject, addWebServerWithHello, sshGoal } from './builders';
import { reaches, withPublicIp } from '../../engine/missions/checks';
import type { Mission } from '../../engine/missions/types';

export const firstDeploy: Mission = {
  id: 'first-deploy',
  number: 1,
  title: 'First deploy',
  tagline: 'Your app runs on a server, but nobody can open it.',
  topics: ['Port publishing', 'Cloud firewall'],
  brief: [
    'You rented a small Hetzner server, web-1 (203.0.113.2), and started a container called hello on it. It is a tiny web app that listens on port 3000. You open http://203.0.113.2:3000 in the browser and the page just hangs.',
    'Two separate things stand between the internet and your app. Docker only forwards a server port into a container when you publish it, and the Hetzner Cloud Firewall in front of web-1 currently lets in nothing but SSH (22/tcp). Open the Trace tab, ask what happens to a request from the Internet to http://203.0.113.2:3000, and read the hops from top to bottom.',
    'Make hello answer on http://203.0.113.2:3000, and keep SSH working: you still need a way into the server.',
  ],
  build(random, now) {
    const project = newProject(1, 'First deploy', random, now);
    addWebServerWithHello(project, random, {
      ports: [22],
      publish: [],
      listenAddress: '0.0.0.0',
    });
    return project;
  },
  goals: [
    {
      id: 'hello-open',
      text: 'http://203.0.113.2:3000 reaches hello from the internet',
      keep: false,
      check: (graph) =>
        withPublicIp(graph, 'web-1', (ip) =>
          reaches(graph, fromInternet(`http://${ip}:3000`), { service: 'hello' }),
        ),
    },
    sshGoal('web-1'),
  ],
  hints: [
    'Open the Trace tab, choose Internet as the source and trace http://203.0.113.2:3000. The first red hop is where the request dies. Fix it, trace again, and the next red hop shows up.',
    "The first red hop is the Cloud Firewall on web-1. Select the web-1 server and open its Firewall tab: only 22/tcp is allowed, so every packet for port 3000 is dropped silently. Opening the firewall alone won't be enough, there is a second layer behind it.",
    'Select the hello card and open its Deploy tab. Under Published ports, publish host port 3000 to container port 3000 on 0.0.0.0 (all interfaces). That is what docker run -p 3000:3000 does.',
    'In web-1 > Firewall > Cloud Firewall, add a rule for 3000/tcp from 0.0.0.0/0 and keep the SSH rule. Then trace again: every hop should be green.',
  ],
  lessons: [
    {
      text: "A container's port is private until you publish it. docker run -p 3000:3000 (or ports: in Compose) makes Docker forward the server's port 3000 into the container.",
      docsUrl: 'https://docs.docker.com/engine/network/port-publishing/',
    },
    {
      text: 'A cloud firewall sits outside the server and drops every packet that no inbound rule allows, so the server never sees it. That is why a blocked request hangs and times out instead of failing fast.',
      docsUrl: 'https://docs.hetzner.com/cloud/firewalls/overview/',
    },
    {
      text: "The symptom tells you the layer: a timeout means a firewall dropped the packet, 'connection refused' means the packet arrived but nothing listens on that port. Publishing and firewall rules are two separate switches, and both must be on.",
      docsUrl: 'https://docs.docker.com/engine/network/port-publishing/',
    },
    {
      text: 'Never remove the SSH rule while you rely on it. Better still, restrict port 22 to your own address instead of the whole internet.',
      docsUrl: 'https://docs.hetzner.com/cloud/firewalls/getting-started/creating-a-firewall/',
    },
  ],
};
