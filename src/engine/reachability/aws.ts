import { subnetPlacements } from '../graph/derived';
import { isCluster } from '../graph/kubernetes';
import type { AlbListener, Host, InfraNode } from '../model/types';
import { AWS_DOCS } from '../net/docs';
import { arrive } from './arrive';
import { checkCloudFirewall } from './cloudFirewall';
import { senderOrigin } from './cluster';
import {
  addHop,
  block,
  hostAt,
  serviceAt,
  symptom,
  type Client,
  type Origin,
  type Run,
} from './run';
import { GATEWAY_TIMEOUT, SERVICE_UNAVAILABLE } from './symptoms';
import type { TraceHop, TraceOutcome } from './types';
import { container } from './upstream';

/**
 * Whether a packet from the internet can enter `host`'s subnet: a "public subnet" is nothing
 * more than a route table with `0.0.0.0/0 → igw`. Returns an outcome only when it cannot.
 * Hosts outside an AWS VPC with subnets are not judged.
 */
export function inboundFromInternet(run: Run, host: Host): TraceOutcome | null {
  const placements = subnetPlacements(run.graph, host);
  if (placements.length === 0) return null;
  const open = placements.find(
    ({ network, subnet }) => subnet.route === 'internet-gateway' && network.internetGateway,
  );
  if (open !== undefined) {
    addHop(
      run,
      'routing',
      'pass',
      `${open.subnet.name} routes 0.0.0.0/0 to the internet gateway`,
      `${host.name} sits in a public subnet: its route table sends internet traffic to the internet gateway of ${open.network.name}.`,
      { at: hostAt(host), docsUrl: AWS_DOCS.internetGateway },
    );
    return null;
  }
  const [first] = placements;
  if (first === undefined) return null;
  const { network, subnet } = first;
  const detail =
    subnet.route === 'internet-gateway'
      ? `${subnet.name} routes to an internet gateway, but ${network.name} has none attached, so the route leads nowhere.`
      : `${subnet.name} has ${subnet.route === 'nat-gateway' ? 'a default route to a NAT gateway, which only carries outbound traffic' : 'only the local route'}. A public subnet is simply one whose route table sends 0.0.0.0/0 to an internet gateway; a public IP does nothing without it.`;
  return block(run, 'routing', `${host.name} is not reachable from the internet`, detail, {
    at: hostAt(host),
    fix:
      subnet.route === 'internet-gateway'
        ? `Attach an internet gateway to ${network.name}.`
        : `Route ${subnet.name} to the internet gateway, or put ${host.name} in a public subnet.`,
    docsUrl: AWS_DOCS.internetGateway,
    symptom: symptom(run, 'timeout', host.publicIp ?? host.endpoint ?? host.name),
  });
}

/**
 * Whether `host` can open connections to the internet. `report` adds the pass hop for hosts
 * outside a VPC with subnets too; the failure case only exists inside one.
 */
export function outboundToInternet(run: Run, host: Host, report: boolean): TraceOutcome | null {
  const placements = subnetPlacements(run.graph, host);
  const at = hostAt(host);
  const [first] = placements;
  if (first === undefined && isCluster(host)) {
    if (report) {
      addHop(
        run,
        'routing',
        'pass',
        `Pods of ${host.name} go out through the address of their node`,
        "A pod's own address is private to the cluster; outbound connections are translated to the IP of the node that runs it, which is why a firewall on the other side sees node addresses.",
        { at },
      );
    }
    return null;
  }
  if (first === undefined) {
    if (report) {
      addHop(
        run,
        'routing',
        'pass',
        host.publicIp === null
          ? `${host.name} goes out through your router's NAT`
          : `${host.name} goes out through its public IP ${host.publicIp}`,
        host.publicIp === null
          ? "A machine behind a home router shares the router's public address for outbound connections."
          : 'Outbound connections leave the server directly from its public address.',
        { at },
      );
    }
    return null;
  }
  const { network, subnet } = first;
  const fail = (title: string, detail: string, fix: string): TraceOutcome =>
    block(run, 'routing', title, detail, {
      at,
      fix,
      docsUrl: AWS_DOCS.natGateway,
      symptom: symptom(run, 'timeout', run.target.host),
    });
  if (subnet.route === 'internet-gateway') {
    if (!network.internetGateway) {
      return fail(
        `${subnet.name} has a route to an internet gateway that doesn't exist`,
        `${network.name} has no internet gateway attached, so outbound packets are dropped.`,
        `Attach an internet gateway to ${network.name}.`,
      );
    }
    if (host.publicIp === null) {
      return fail(
        `${host.name} has no public IP to go out with`,
        `${subnet.name} routes to the internet gateway, which translates only instances that have a public IP. Without one the connection times out.`,
        `Give ${host.name} a public IP, or route ${subnet.name} to a NAT gateway.`,
      );
    }
    if (report) {
      addHop(
        run,
        'routing',
        'pass',
        `${host.name} goes out via the internet gateway`,
        `${subnet.name} routes 0.0.0.0/0 to the internet gateway and ${host.name} has the public IP ${host.publicIp}.`,
        { at, docsUrl: AWS_DOCS.internetGateway },
      );
    }
    return null;
  }
  if (subnet.route === 'nat-gateway') {
    const nat = network.subnets.find((candidate) =>
      network.natGatewaySubnetIds.includes(candidate.id),
    );
    if (!network.internetGateway || nat === undefined) {
      return fail(
        `${subnet.name} routes to a NAT gateway that doesn't exist`,
        network.internetGateway
          ? `${network.name} has no NAT gateway, so outbound packets are dropped.`
          : `${network.name} has no internet gateway, and a NAT gateway needs one to reach the internet.`,
        `Create a NAT gateway in a public subnet of ${network.name}.`,
      );
    }
    addHop(
      run,
      'routing',
      'pass',
      `${host.name} goes out via the NAT gateway`,
      `${subnet.name} routes 0.0.0.0/0 to the NAT gateway in ${nat.name}, which rewrites the source to its own public address. Nothing from the internet can start a connection back in.`,
      { at, docsUrl: AWS_DOCS.natGateway },
    );
    return null;
  }
  return fail(
    `${subnet.name} has no route to the internet`,
    `${subnet.name} is a private subnet with only the local route, so outbound connections time out. This is why docker pull and calls to external APIs hang on a private instance.`,
    `Route ${subnet.name} to a NAT gateway placed in a public subnet.`,
  );
}

/** A request for something outside the project leaves through the sender's own route to the internet. */
export function egress(run: Run, client: Client): TraceOutcome {
  const { host } = client;
  if (host === null) {
    return block(
      run,
      'dns',
      `${run.target.host} doesn't resolve`,
      'No DNS zone in this project covers it.',
      { symptom: symptom(run, 'dns') },
    );
  }
  const failed = outboundToInternet(run, host, true);
  if (failed !== null) return failed;
  return { kind: 'reached', target: { type: 'host', id: host.id } };
}

function covers(domain: string, host: string): boolean {
  const name = domain.toLowerCase();
  if (!name.startsWith('*.')) return name === host;
  const suffix = name.slice(1);
  const label = host.slice(0, Math.max(0, host.length - suffix.length));
  return host.endsWith(suffix) && label !== '' && !label.includes('.');
}

const albOrigin = (alb: Host, ip: string): Origin => ({
  ranges: [`${ip}/32`],
  label: `${alb.name} (${ip})`,
  cidrText: `${ip}/32`,
  cloudflare: false,
  securityGroup: alb.name,
  host: alb,
});

interface Attempt {
  target: Host;
  outcome: TraceOutcome;
  hops: TraceHop[];
}

/** The ALB opens its own connection to a target over the VPC; the target's security group must allow it. */
function toTarget(run: Run, alb: Host, target: Host, port: number, path: string): Attempt {
  const saved = {
    target: run.target,
    upstream: run.upstream,
    edge: run.edge,
    depth: run.proxyDepth,
    albTarget: run.albTarget,
  };
  const start = run.hops.length;
  run.target = { ...run.target, scheme: 'http', port, path };
  run.upstream = true;
  run.albTarget = true;
  run.edge = null;
  let outcome: TraceOutcome;
  const shared = alb.interfaces
    .map((ours) => ({
      ours,
      theirs: target.interfaces.find((i) => i.networkId === ours.networkId),
    }))
    .find((pair) => pair.theirs !== undefined);
  if (shared?.theirs === undefined) {
    outcome = block(
      run,
      'routing',
      `${alb.name} and ${target.name} share no VPC`,
      'An ALB reaches its targets over private addresses, so both must have an interface in the same VPC.',
      { at: hostAt(target), symptom: GATEWAY_TIMEOUT },
    );
  } else {
    addHop(
      run,
      'routing',
      'pass',
      `${alb.name} → ${target.name} over the VPC (${shared.ours.ip} → ${shared.theirs.ip})`,
      "The load balancer opens a new connection to the target's private address; the client's address never reaches the target.",
      { at: hostAt(target), docsUrl: AWS_DOCS.albListeners },
    );
    outcome = arrive(run, target, shared.theirs.ip, albOrigin(alb, shared.ours.ip), true);
  }
  const hops = run.hops.splice(start);
  run.target = saved.target;
  run.upstream = saved.upstream;
  run.edge = saved.edge;
  run.proxyDepth = saved.depth;
  run.albTarget = saved.albTarget;
  return { target, outcome, hops };
}

function forwardToTargets(run: Run, alb: Host, listener: AlbListener): TraceOutcome {
  const at = hostAt(alb);
  const targets = listener.targets.flatMap((entry) => {
    const host = run.graph.hosts.find((candidate) => candidate.id === entry.hostId);
    return host === undefined ? [] : [{ host, port: entry.port }];
  });
  if (targets.length === 0) {
    return block(
      run,
      'load-balancer',
      `The target group of port ${String(listener.port)} is empty`,
      'The listener forwards to a target group that has no registered targets, so the ALB answers 503 itself.',
      {
        at,
        fix: `Register an instance as a target of ${alb.name}'s listener on ${String(listener.port)}.`,
        docsUrl: AWS_DOCS.albHealth,
        symptom: SERVICE_UNAVAILABLE,
      },
    );
  }
  const checked = targets.map((entry) =>
    toTarget(run, alb, entry.host, entry.port, listener.healthCheckPath),
  );
  const healthy = checked.flatMap((attempt, index) =>
    attempt.outcome.kind === 'reached' ? [{ attempt, port: targets[index]?.port ?? 0 }] : [],
  );
  const failureOf = (attempt: Attempt): string => {
    const failure = attempt.hops.find((hop) => hop.status === 'fail');
    return failure === undefined ? '' : `${failure.title}. ${failure.detail}`;
  };
  const failOpen = healthy.length === 0;
  const chosen = healthy[0] ?? { attempt: checked[0], port: targets[0]?.port ?? 0 };
  if (chosen.attempt === undefined) return { kind: 'blocked', symptom: SERVICE_UNAVAILABLE };
  if (failOpen) {
    addHop(
      run,
      'load-balancer',
      'warn',
      `All targets of port ${String(listener.port)} are unhealthy: ${alb.name} fails open`,
      `The ALB probes GET ${listener.healthCheckPath} on every target and none answers (${failureOf(chosen.attempt)}). When every registered target is unhealthy the ALB does not answer 503: it sends requests to all of them anyway, hoping the health check is the broken part. The client sees whatever the target does: 504 if the target's security group drops the connection, 502 if it refuses or resets it.`,
      {
        at,
        fix: `Make ${listener.healthCheckPath} answer on the target port, and allow ${alb.name}'s security group (sg:${alb.name}) in the target's security group.`,
        docsUrl: AWS_DOCS.albHealth,
      },
    );
  }
  if (!failOpen) {
    addHop(
      run,
      'load-balancer',
      'pass',
      `${alb.name} sends the request to ${chosen.attempt.target.name}:${String(chosen.port)}`,
      `The ALB probes GET ${listener.healthCheckPath} on each target; ${String(healthy.length)} of ${String(checked.length)} are healthy and it picks one of them.`,
      { at, docsUrl: AWS_DOCS.albHealth },
    );
    for (const attempt of checked.filter((entry) => entry.outcome.kind !== 'reached')) {
      addHop(
        run,
        'load-balancer',
        'warn',
        `Target ${attempt.target.name} is unhealthy`,
        `The ALB takes it out of rotation. ${failureOf(attempt)}`.trim(),
        { at: hostAt(attempt.target), docsUrl: AWS_DOCS.albHealth },
      );
    }
  }
  const real = toTarget(run, alb, chosen.attempt.target, chosen.port, run.target.path);
  run.hops.push(...real.hops);
  run.upstream = true;
  return real.outcome;
}

function listenerFor(run: Run, alb: Host, origin: Origin, followedRedirect: boolean): TraceOutcome {
  const { port, scheme, host } = run.target;
  const at = hostAt(alb);
  const endpoint = alb.endpoint ?? alb.name;
  const listener = alb.listeners.find((candidate) => candidate.port === port);
  if (listener === undefined) {
    return block(
      run,
      'load-balancer',
      `${alb.name} has no listener on port ${String(port)}`,
      'An ALB only accepts connections on the ports it has a listener for; a packet to any other port gets no answer.',
      {
        at,
        fix: `Add a listener for ${String(port)} in ${alb.name}'s Listeners.`,
        docsUrl: AWS_DOCS.albListeners,
        symptom: symptom(run, 'timeout', endpoint),
      },
    );
  }
  if (listener.protocol === 'http' && scheme === 'https') {
    return block(
      run,
      'load-balancer',
      `The listener on ${String(port)} speaks HTTP, not HTTPS`,
      'The client starts a TLS handshake, but a plain HTTP listener has no certificate and answers with garbage.',
      {
        at,
        fix: `Use http:// for this listener, or add an HTTPS listener with a certificate for ${host}.`,
        docsUrl: AWS_DOCS.albHttps,
        symptom: symptom(run, 'tls', endpoint),
      },
    );
  }
  if (listener.protocol === 'https' && scheme === 'http') {
    return block(
      run,
      'load-balancer',
      `The listener on ${String(port)} expects HTTPS`,
      'An HTTPS listener waits for a TLS handshake and drops a plain HTTP request.',
      {
        at,
        fix: `Use https:// for port ${String(port)}.`,
        docsUrl: AWS_DOCS.albHttps,
        symptom: symptom(run, 'reset', endpoint),
      },
    );
  }

  if (listener.redirectToHttps) {
    if (run.edge?.sslMode === 'flexible') {
      return block(
        run,
        'load-balancer',
        `${alb.name} redirects HTTP to HTTPS, and Cloudflare keeps asking over HTTP`,
        'In Flexible mode Cloudflare always connects to the origin over HTTP. The listener answers 301 to https://, Cloudflare serves that redirect to the browser, the browser asks Cloudflare for https:// again, and the loop never ends.',
        {
          at,
          fix: 'Switch the zone to Full or Full (strict), and keep the redirect on the origin.',
          docsUrl: 'https://developers.cloudflare.com/ssl/troubleshooting/too-many-redirects/',
          symptom: symptom(run, 'redirects', endpoint),
        },
      );
    }
    if (followedRedirect)
      return block(run, 'load-balancer', 'Redirect loop', 'The HTTPS listener also redirects.', {
        at,
        symptom: symptom(run, 'redirects', endpoint),
      });
    addHop(
      run,
      'load-balancer',
      'warn',
      `Listener ${String(port)} answers 301 to https://${host}/`,
      'The listener only redirects. The client follows it with a new request on 443, which the trace continues with.',
      { at, docsUrl: AWS_DOCS.albListeners },
    );
    run.target = { ...run.target, scheme: 'https', port: 443 };
    const blocked = checkCloudFirewall(run, alb, endpoint, origin);
    if (blocked !== null) return blocked;
    return listenerFor(run, alb, origin, true);
  }

  if (listener.protocol === 'https') {
    const covered = listener.certificateDomain !== null && covers(listener.certificateDomain, host);
    if (covered) {
      addHop(
        run,
        'load-balancer',
        'pass',
        `${alb.name} terminates TLS for ${host} with its ACM certificate`,
        `The certificate for ${listener.certificateDomain ?? ''} covers this name; behind the ALB the request continues as plain HTTP inside the VPC.`,
        { at, docsUrl: AWS_DOCS.albHttps },
      );
    } else if (run.edge?.sslMode === 'full') {
      addHop(
        run,
        'load-balancer',
        'warn',
        `${alb.name} presents a certificate that doesn't cover ${host}`,
        'Cloudflare in Full mode accepts any certificate, so the page works, but nothing proves it is your ALB.',
        {
          at,
          fix: `Attach an ACM certificate for ${host} and switch to Full (strict).`,
          docsUrl: AWS_DOCS.albHttps,
        },
      );
    } else {
      return block(
        run,
        'load-balancer',
        listener.certificateDomain === null
          ? `The HTTPS listener on ${String(port)} has no certificate`
          : `The certificate for ${listener.certificateDomain} doesn't cover ${host}`,
        run.edge === null
          ? `The client checks that the certificate names ${host}: SSL: no alternative certificate subject name matches.`
          : "Full (strict) requires a certificate that is valid for the name, and the ALB's isn't.",
        {
          at,
          fix: `Request an ACM certificate for ${host} and attach it to the listener.`,
          docsUrl: AWS_DOCS.albHttps,
          symptom: symptom(run, 'cert', endpoint),
        },
      );
    }
  }
  return forwardToTargets(run, alb, listener);
}

/** A packet reaches the ALB: its security group first, then the listener on that port. */
export function albArrive(run: Run, alb: Host, arrivalIp: string, origin: Origin): TraceOutcome {
  const blocked = checkCloudFirewall(run, alb, arrivalIp, origin);
  if (blocked !== null) return blocked;
  return listenerFor(run, alb, origin, false);
}

/** A packet reaches an RDS instance: its security group, then the database. No ufw, no Docker. */
export function managedDatabaseArrive(
  run: Run,
  host: Host,
  arrivalIp: string,
  origin: Origin,
  applyCloudFirewall: boolean,
): TraceOutcome {
  if (applyCloudFirewall) {
    const blocked = checkCloudFirewall(run, host, arrivalIp, origin);
    if (blocked !== null) return blocked;
  }
  const database = run.graph.nodes.find(
    (node): node is InfraNode => node.placement?.hostId === host.id,
  );
  if (database === undefined) {
    return block(
      run,
      'listener',
      `${host.name} has no database`,
      'The RDS instance exists, but no database runs on it yet.',
      {
        at: hostAt(host),
        fix: `Place a database on ${host.name}.`,
        docsUrl: AWS_DOCS.rdsVpc,
        symptom: symptom(run, 'refused', arrivalIp),
      },
    );
  }
  addHop(
    run,
    'listener',
    'pass',
    `${host.name} is a managed database`,
    'RDS runs the engine for you: there is no SSH, no Docker and no ufw on it, only its security group in front.',
    { at: serviceAt(database), docsUrl: AWS_DOCS.rdsVpc },
  );
  return container(run, database, run.target.port, {
    via: 'docker-network',
    scheme: run.target.scheme,
    ip: arrivalIp,
  });
}

/**
 * The client dials the DNS endpoint of an ALB or RDS instance. From inside the same VPC it
 * resolves to a private address; from anywhere else only a public ALB, or a publicly
 * accessible database in a public subnet, answers.
 */
export function endpointArrive(run: Run, target: Host, client: Client): TraceOutcome {
  const endpoint = target.endpoint ?? target.name;
  const at = hostAt(target);
  const label = target.kind === 'load-balancer' ? 'load balancer' : 'database';
  const sender = client.host;
  const shared =
    sender === null
      ? undefined
      : target.interfaces.find((iface) =>
          sender.interfaces.some((ours) => ours.networkId === iface.networkId),
        );
  const senderIface =
    sender === null || shared === undefined
      ? undefined
      : sender.interfaces.find((ours) => ours.networkId === shared.networkId);
  if (shared !== undefined && senderIface !== undefined && sender !== null) {
    addHop(
      run,
      'routing',
      'pass',
      `${endpoint} resolves to ${shared.ip} inside the VPC`,
      `${sender.name} and ${target.name} share a VPC, so the name resolves to a private address and the packet never leaves it.`,
      { at, docsUrl: AWS_DOCS.rdsVpc },
    );
    return arrive(run, target, shared.ip, senderOrigin(run.graph, sender, senderIface), true);
  }

  const placements = subnetPlacements(run.graph, target);
  const publicSubnet = placements.some(
    ({ network, subnet }) => subnet.route === 'internet-gateway' && network.internetGateway,
  );
  const exposed =
    target.kind === 'load-balancer' ? publicSubnet : target.publiclyAccessible && publicSubnet;
  if (!exposed) {
    const reason =
      target.kind === 'load-balancer'
        ? `${target.name} sits only in subnets without a route to an internet gateway, so it is an internal load balancer.`
        : target.publiclyAccessible
          ? `${target.name} is marked publicly accessible, but none of its subnets routes to an internet gateway.`
          : `${target.name} is not publicly accessible: its endpoint resolves to a private address that exists only inside the VPC, whatever its security group allows.`;
    return block(run, 'routing', `${endpoint} resolves to a private address`, reason, {
      at,
      fix:
        target.kind === 'managed-database'
          ? `Connect from an instance in the same VPC, or set Publicly accessible on ${target.name} (and put it in a public subnet).`
          : `Place ${target.name} in public subnets.`,
      docsUrl: target.kind === 'load-balancer' ? AWS_DOCS.alb : AWS_DOCS.rdsAccess,
      symptom: symptom(run, 'timeout', endpoint),
    });
  }
  if (sender !== null) {
    const failed = outboundToInternet(run, sender, false);
    if (failed !== null) return failed;
  }
  addHop(
    run,
    'routing',
    'pass',
    `${endpoint} resolves to public addresses`,
    `The ${label} is reachable from the internet, so traffic takes the public path and its security group applies.`,
    { at, docsUrl: target.kind === 'load-balancer' ? AWS_DOCS.alb : AWS_DOCS.rdsAccess },
  );
  return arrive(run, target, endpoint, client.origin, true);
}
