import { fromInternet, newProject, addWebServerWithHello, publishPort, sshGoal } from './builders';
import { reaches, withPublicIp } from '../../engine/missions/checks';
import type { Mission } from '../../engine/missions/types';

export const localhostTrap: Mission = {
  id: 'localhost-trap',
  number: 2,
  title: "Why won't it open?",
  tagline: 'Port published, firewall open, and it still fails.',
  topics: ['Listen address', 'Reading a trace'],
  brief: [
    'Same server (web-1, 203.0.113.2), a new version of hello. This time you did everything right: port 3000 is published, and the Cloud Firewall allows 3000/tcp. Yet http://203.0.113.2:3000 fails again, only now the connection is reset instead of timing out.',
    'Stop guessing and open the Trace tab. Trace a request from the Internet to http://203.0.113.2:3000 and look at where the hops stop being green. Every hop has a short explanation and a fix.',
    'Make hello reachable on http://203.0.113.2:3000 without touching the firewall or the publication, and keep SSH working.',
  ],
  build(random, now) {
    const project = newProject(2, "Why won't it open?", random, now);
    addWebServerWithHello(project, random, {
      ports: [22, 3000],
      publish: [publishPort(3000)],
      listenAddress: '127.0.0.1',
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
    'Open the Trace tab and trace http://203.0.113.2:3000 from the Internet. The firewall and the port publication are green. The red hop is the last one, inside the container.',
    "The red hop says hello listens on 127.0.0.1:3000. Inside a container, 127.0.0.1 means the container itself. Docker delivers the forwarded connection to the container's network interface, and a process bound to localhost never sees it.",
    "Select hello and open its Networking tab. The listen port 3000 has an Address setting, and it is the one that's wrong.",
    "Change Address from 127.0.0.1 (localhost only) to 0.0.0.0 (all interfaces). In a real app that is HOST=0.0.0.0, --host 0.0.0.0, or listen('0.0.0.0'), depending on the framework.",
  ],
  lessons: [
    {
      text: 'Every container has its own network namespace, so 127.0.0.1 inside a container is the container itself, not the server. A service meant to be reached from outside must listen on 0.0.0.0.',
      docsUrl: 'https://docs.docker.com/engine/network/',
    },
    {
      text: "In Node.js, server.listen(port) without a host accepts connections on all interfaces, but many dev servers default to localhost. Check the bind address first when 'it works on my machine' fails inside Docker.",
      docsUrl: 'https://nodejs.org/api/net.html#serverlistenport-host-backlog-callback',
    },
    {
      text: 'The same trap hits databases: PostgreSQL listens on localhost only by default, and you have to set listen_addresses before another container can connect.',
      docsUrl:
        'https://www.postgresql.org/docs/current/runtime-config-connection.html#GUC-LISTEN-ADDRESSES',
    },
    {
      text: 'A published port forwards to the container port and nothing more. Whether the process inside accepts the connection is a separate question, and the one trace hop that answers it is the last one.',
      docsUrl: 'https://docs.docker.com/engine/network/port-publishing/',
    },
  ],
};
