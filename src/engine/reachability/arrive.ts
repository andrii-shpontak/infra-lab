import { isCluster } from '../graph/kubernetes';
import { publishAddressProblem } from '../graph/validation';
import type { Host, InfraNode, PortPublish } from '../model/types';
import { albArrive, managedDatabaseArrive } from './aws';
import { checkCloudFirewall, firewallAllows } from './cloudFirewall';
import { clusterArrive } from './cluster';
import { addHop, block, hostAt, serviceAt, symptom, type Origin, type Run } from './run';
import { container } from './upstream';
import type { TraceOutcome } from './types';

const UFW_DOCS = 'https://help.ubuntu.com/community/UFW';
const DOCKER_UFW_DOCS =
  'https://docs.docker.com/engine/network/packet-filtering-firewalls/#docker-and-ufw';
const PUBLISH_DOCS = 'https://docs.docker.com/engine/network/port-publishing/';
interface Listener {
  node: InfraNode;
  publish: PortPublish;
}

interface ListenerSearch {
  listener: Listener | null;
  /** The next two only explain why nothing matched. */
  loopback: Listener | null;
  broken: { node: InfraNode; problem: string } | null;
}

function findListener(run: Run, host: Host, arrivalIp: string, port: number): ListenerSearch {
  const search: ListenerSearch = { listener: null, loopback: null, broken: null };
  for (const node of run.graph.nodes) {
    if (node.placement?.hostId !== host.id) continue;
    for (const publish of node.placement.publish) {
      if (publish.hostPort !== port || publish.protocol !== 'tcp') continue;
      const problem = publishAddressProblem(host, publish);
      if (problem !== null) {
        search.broken ??= { node, problem };
      } else if (publish.hostAddress === '0.0.0.0' || publish.hostAddress === arrivalIp) {
        search.listener ??= { node, publish };
      } else if (publish.hostAddress === '127.0.0.1') {
        search.loopback ??= { node, publish };
      }
    }
  }
  return search;
}

/** Step 6: a packet reaches server `host` on `arrivalIp`. */
export function arrive(
  run: Run,
  host: Host,
  arrivalIp: string,
  origin: Origin,
  applyCloudFirewall: boolean,
): TraceOutcome {
  if (isCluster(host)) return clusterArrive(run, host, arrivalIp, origin, applyCloudFirewall);
  if (host.kind === 'load-balancer') return albArrive(run, host, arrivalIp, origin);
  if (host.kind === 'managed-database') {
    return managedDatabaseArrive(run, host, arrivalIp, origin, applyCloudFirewall);
  }
  const { port } = run.target;
  const at = hostAt(host);

  if (applyCloudFirewall) {
    const blocked = checkCloudFirewall(run, host, arrivalIp, origin);
    if (blocked !== null) return blocked;
  }

  const search = findListener(run, host, arrivalIp, port);
  const sshd = search.listener === null && port === 22;

  if (!host.hostFirewall.enabled) {
    addHop(
      run,
      'host-firewall',
      'pass',
      `ufw is inactive on ${host.name}`,
      'The server itself filters nothing.',
      { at },
    );
  } else if (firewallAllows(host.hostFirewall, port, 'tcp', origin.ranges)) {
    addHop(
      run,
      'host-firewall',
      'pass',
      `ufw on ${host.name} allows ${String(port)}/tcp from ${origin.label}`,
      'A ufw rule covers the source.',
      { at, docsUrl: UFW_DOCS },
    );
  } else if (search.listener !== null) {
    addHop(
      run,
      'host-firewall',
      'warn',
      `ufw doesn't allow ${String(port)}/tcp, but Docker does`,
      "Docker publishes ports with its own iptables rules, which packets hit before ufw's. The port is open anyway.",
      {
        at,
        docsUrl: DOCKER_UFW_DOCS,
        fix: "If it shouldn't be public, publish on 127.0.0.1 (and put a proxy in front), filter it in Docker's DOCKER-USER iptables chain (the ufw-docker tool wires ufw rules into it), or close it in the cloud firewall, which sits outside the server.",
      },
    );
  } else {
    const lockout = port === 22 ? '; enabling ufw without an SSH rule locks you out' : '';
    return block(
      run,
      'host-firewall',
      `ufw on ${host.name} drops ${String(port)}/tcp`,
      `ufw is enabled and no rule allows it${lockout}.`,
      {
        at,
        docsUrl: UFW_DOCS,
        fix:
          origin.cidrText === '0.0.0.0/0'
            ? `ufw allow ${String(port)}/tcp`
            : `ufw allow from ${origin.cidrText} to any port ${String(port)} proto tcp`,
        symptom: symptom(run, 'timeout', arrivalIp),
      },
    );
  }

  if (search.listener === null && !sshd) {
    let detail = `Nothing is published on ${arrivalIp}:${String(port)} and no server process listens there.`;
    let fix = "Publish the port in the service's Deploy tab.";
    if (search.broken !== null) {
      detail = search.broken.problem;
      fix = `Fix the host address of ${search.broken.node.name}'s publication in its Deploy tab.`;
    } else if (search.loopback !== null) {
      detail = `${search.loopback.node.name} is published on 127.0.0.1:${String(port)}, which only accepts connections from ${host.name} itself.`;
      fix = `Publish on 0.0.0.0 or on ${arrivalIp}.`;
    }
    return block(
      run,
      'listener',
      `Nothing on ${host.name} listens on ${String(port)}/tcp`,
      detail,
      {
        at,
        fix,
        docsUrl: PUBLISH_DOCS,
        symptom: symptom(run, 'refused', arrivalIp),
      },
    );
  }

  if (search.listener === null) {
    const { scheme } = run.target;
    const plain = scheme === 'ssh' || scheme === 'tcp';
    addHop(
      run,
      'listener',
      plain ? 'pass' : 'warn',
      plain ? `sshd on ${host.name} accepts SSH on port 22` : `sshd speaks SSH, not ${scheme}`,
      plain
        ? "The server's own SSH daemon listens on port 22."
        : `Port 22 is the server's SSH daemon, so a ${scheme} client gets no useful answer.`,
      { at },
    );
    return { kind: 'reached', target: { type: 'host', id: host.id } };
  }

  const { node, publish } = search.listener;
  addHop(
    run,
    'docker-publish',
    'pass',
    `${publish.hostAddress}:${String(port)} → ${node.name}:${String(publish.containerPort)}`,
    'Docker forwards the port into the container (docker-proxy / iptables DNAT).',
    { at: serviceAt(node), docsUrl: PUBLISH_DOCS },
  );
  return container(run, node, publish.containerPort, {
    via: 'publish',
    scheme: run.target.scheme,
    ip: arrivalIp,
  });
}
