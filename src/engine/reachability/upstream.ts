import { containerAddresses } from '../graph/derived';
import { nodeLabel } from '../environments/helpers';
import type {
  InfraGraph,
  InfraNode,
  KubernetesCluster,
  ProxyNode,
  ProxyRoute,
} from '../model/types';
import { CERT_MANAGER_DOCS, CLOUDFLARE_DOCS, K8S_DOCS } from '../net/docs';
import { parseIpv4 } from '../net/ipv4';
import { containerState } from '../resources/state';
import { acmeProblem } from './acme';
import { clusterOf } from '../graph/kubernetes';
import { ingressUpstream, k8sConnect } from './cluster';
import { addHop, block, serviceAt, symptom, type Run } from './run';
import { connectByAddress } from './trace';
import type { TargetScheme, TraceOutcome } from './types';

const PUBLISH_DOCS = 'https://docs.docker.com/engine/network/port-publishing/';
export const DOCKER_DNS_DOCS = 'https://docs.docker.com/engine/network/#dns-services';
const PROXY_DOCS = {
  caddy: 'https://caddyserver.com/docs/caddyfile/directives/reverse_proxy',
  nginx: 'https://nginx.org/en/docs/http/request_processing.html',
  traefik: 'https://doc.traefik.io/traefik/routing/routers/',
  cloudflared: CLOUDFLARE_DOCS.tunnelConfig,
  ingress: K8S_DOCS.ingress,
} as const;
const MAX_PROXY_DEPTH = 5;

export type Via = 'publish' | 'docker-dns' | 'docker-network' | 'loopback' | 'k8s';

const isHttp = (scheme: TargetScheme): boolean => scheme === 'http' || scheme === 'https';

/** Step 7: the connection arrives inside the container. `port` is the container's own port. */
export function container(
  run: Run,
  node: InfraNode,
  port: number,
  connection: { via: Via; scheme: TargetScheme; ip: string },
): TraceOutcome {
  const { via, scheme, ip } = connection;
  const at = serviceAt(node);
  const listeners = node.listen.filter((listen) => listen.port === port);
  const listener = listeners.find((l) => l.address !== '127.0.0.1') ?? listeners[0];
  const refusal = via === 'publish' ? 'reset' : 'refused';

  const state = containerState(run.graph, node);
  if (state.status === 'restarting') {
    return block(run, 'container', state.title, state.detail, {
      at,
      fix: state.fix,
      docsUrl: state.docsUrl,
      symptom: symptom(run, 'refused', ip),
    });
  }

  if (listener === undefined) {
    const ports = [...new Set(node.listen.map((l) => l.port))];
    const publishedAs = node.placement?.publish.find(
      (p) => p.hostPort === port && p.containerPort !== port,
    );
    const hint =
      publishedAs === undefined
        ? ''
        : ` ${String(port)} is the published host port; other containers use the container port ${String(publishedAs.containerPort)}.`;
    return block(
      run,
      'container',
      `${node.name} doesn't listen on ${String(port)}`,
      `It listens on ${ports.length === 0 ? 'no port at all' : ports.join(', ')}.${hint}`,
      {
        at,
        fix: `Connect to a port ${node.name} listens on, or add a listen port in its Deploy tab.`,
        docsUrl: PUBLISH_DOCS,
        symptom: symptom(run, refusal, ip),
      },
    );
  }

  if (listener.address === '127.0.0.1' && via !== 'loopback') {
    return block(
      run,
      'container',
      `${node.name} listens on 127.0.0.1:${String(port)}`,
      `It only accepts connections from inside its own container. Traffic from ${via === 'k8s' ? 'other pods' : 'Docker'} arrives on the container's network interface, which 127.0.0.1 doesn't cover.`,
      {
        at,
        fix: "Listen on 0.0.0.0 (e.g. HOST=0.0.0.0, --host 0.0.0.0, listen_addresses='*' for Postgres).",
        docsUrl: PUBLISH_DOCS,
        symptom: symptom(run, refusal, ip),
      },
    );
  }

  if (scheme === 'https' && node.kind !== 'proxy') {
    return block(
      run,
      'container',
      `${node.name} serves plain HTTP on ${String(port)}`,
      'TLS is terminated by a reverse proxy, not by the app.',
      {
        at,
        fix: 'Use http:// for direct access, or go through the proxy.',
        symptom: symptom(run, 'tls', ip),
      },
    );
  }

  if (isHttp(scheme) && node.kind === 'database') {
    if (run.upstream) {
      return block(
        run,
        'container',
        `${node.name} speaks the ${node.engine} protocol, not HTTP`,
        `The proxy sent an HTTP request to a ${node.engine} server, which can't answer it.`,
        {
          at,
          fix: `Point the route at an app, not at ${node.name}.`,
          symptom: symptom(run, 'reset', ip),
        },
      );
    }
    addHop(
      run,
      'container',
      'warn',
      `${node.name} speaks the ${node.engine} protocol, not HTTP`,
      `The port is open, but an HTTP client gets garbage back from a ${node.engine} server.`,
      { at, fix: `Use a ${node.engine} client or a tcp:// target for ${node.name}.` },
    );
    return { kind: 'reached', target: { type: 'service', id: node.id } };
  }

  if (node.kind === 'proxy' && isHttp(scheme)) return enterProxy(run, node);

  const dualStack = listener.address === '::' ? ' On Linux :: also accepts IPv4 (dual-stack).' : '';
  addHop(
    run,
    'container',
    'pass',
    `${node.name} accepts the connection on ${listener.address}:${String(port)}`,
    `The process inside the container is listening.${dualStack}`,
    { at },
  );
  return { kind: 'reached', target: { type: 'service', id: node.id } };
}

function routeRank(route: ProxyRoute, host: string): number | null {
  const pattern = route.host.toLowerCase();
  if (pattern === '') return 0;
  if (pattern === host) return 2;
  if (pattern.startsWith('*.')) {
    const suffix = pattern.slice(1);
    const label = host.slice(0, host.length - suffix.length);
    if (host.endsWith(suffix) && label !== '' && !label.includes('.')) return 1;
  }
  return null;
}

export function bestRoute(proxyNode: ProxyNode, host: string, path: string): ProxyRoute | null {
  const matches = proxyNode.routes.flatMap((route) => {
    const rank = routeRank(route, host);
    return rank !== null && path.startsWith(route.pathPrefix) ? [{ route, rank }] : [];
  });
  matches.sort((a, b) => b.rank - a.rank || b.route.pathPrefix.length - a.route.pathPrefix.length);
  return matches[0]?.route ?? null;
}

/** Step 8: the reverse proxy picks a route by the Host header and path. */
export function enterProxy(run: Run, node: ProxyNode): TraceOutcome {
  const { host, path, scheme } = run.target;
  const at = serviceAt(node);
  const layer = node.engine === 'ingress' ? 'ingress' : 'proxy';
  run.proxyDepth += 1;
  if (run.proxyDepth > MAX_PROXY_DEPTH) {
    return block(
      run,
      layer,
      'Proxy loop',
      `The request passed through ${String(MAX_PROXY_DEPTH)} proxies without reaching an app; their routes point at each other.`,
      {
        at,
        fix: 'Point a route at an app instead of another proxy.',
        symptom: symptom(run, 'reset'),
      },
    );
  }

  if (run.acme && run.proxyDepth === 1 && !run.upstream) {
    addHop(
      run,
      layer,
      'pass',
      `${node.name} answers the validation request itself`,
      'The ACME client built into the proxy serves the challenge response before any route is looked at.',
      { at },
    );
    return { kind: 'reached', target: { type: 'service', id: node.id } };
  }

  const handshake = presentCertificate(run, node);
  if (handshake !== null) return handshake;

  const route = bestRoute(node, host, path);
  const ipNote =
    parseIpv4(host) === null
      ? ''
      : ` You connected by IP, so the Host header is ${host}; proxies route by the name in that header.`;
  const unnamed = route === null || route.host === '';
  if (
    unnamed &&
    scheme === 'https' &&
    run.proxyDepth === 1 &&
    !run.upstream &&
    (node.engine === 'caddy' || node.engine === 'nginx')
  ) {
    const caddy = node.engine === 'caddy';
    return block(
      run,
      layer,
      `${node.name} has no certificate for ${host}`,
      caddy
        ? `Caddy gets a certificate only for a named site, and the catch-all block listens on plain HTTP (:80). A TLS handshake for ${host} fails before any route is looked at.${ipNote}`
        : `The generated nginx config ends the handshake for a server name it doesn't know (ssl_reject_handshake), instead of serving the first site's certificate.${ipNote}`,
      {
        at,
        fix: `Use a host name that ${node.name} has a route for, or http:// for a catch-all route.`,
        docsUrl: caddy
          ? 'https://caddyserver.com/docs/automatic-https'
          : 'https://nginx.org/en/docs/http/ngx_http_ssl_module.html#ssl_reject_handshake',
        symptom:
          run.edge === null
            ? caddy
              ? `curl: (35) TLS alert, internal error (Caddy has no certificate for ${host})`
              : 'curl: (35) OpenSSL/3: error:0A000458:SSL routines::tlsv1 unrecognized name'
            : symptom(run, 'tls'),
      },
    );
  }
  if (route === null) {
    let noRoute: string;
    if (node.engine === 'caddy') {
      noRoute = `HTTP/1.1 200 OK with an empty body (Caddy has no site for ${host})`;
    } else if (node.engine === 'nginx') {
      noRoute = 'curl: (52) Empty reply from server (nginx catch-all: return 444)';
    } else if (node.engine === 'cloudflared') {
      noRoute = 'HTTP/1.1 404 Not Found from the catch-all ingress rule';
    } else if (node.engine === 'ingress') {
      noRoute = 'HTTP/1.1 404 Not Found from the ingress controller (default backend)';
    } else {
      noRoute = '404 page not found';
    }
    return block(
      run,
      layer,
      `${node.name} has no route for ${host}${path}`,
      `No route matches the Host header ${host} with path ${path}.${ipNote}`,
      {
        at,
        fix: `Add a route for ${host} in ${node.name}'s Networking tab.`,
        docsUrl:
          node.engine === 'nginx'
            ? 'https://nginx.org/en/docs/http/server_names.html#miscellaneous_names'
            : PROXY_DOCS[node.engine],
        symptom: run.upstream ? symptom(run, 'reset') : noRoute,
      },
    );
  }

  const routeText = `${route.host === '' ? '*' : route.host}${route.pathPrefix}`;
  if (
    run.edge?.sslMode === 'flexible' &&
    run.target.scheme === 'http' &&
    node.engine === 'caddy' &&
    node.tls !== 'off' &&
    route.host !== ''
  ) {
    return block(
      run,
      'proxy',
      `${node.name} redirects http://${host} to https://, and Cloudflare keeps asking over HTTP`,
      `Caddy serves a named site on HTTPS and answers plain HTTP with a redirect to https://. In Flexible mode Cloudflare always connects over HTTP, so it gets the redirect, hands it to the browser, the browser asks for https:// again, and the loop never ends.`,
      {
        at,
        fix: 'Switch the zone to Full (strict) (and keep a certificate on the origin).',
        docsUrl: CLOUDFLARE_DOCS.tooManyRedirects,
        symptom: symptom(run, 'redirects'),
      },
    );
  }
  const members = poolOf(run, node, route);
  if (members.length >= 2) return balancedPool(run, node, members, routeText);

  const target = run.graph.nodes.find((candidate) => candidate.id === route.targetId);
  if (target === undefined) {
    return block(
      run,
      layer,
      `${node.name} routes ${routeText} to a service that doesn't exist`,
      'The route points at a deleted service.',
      {
        at,
        fix: `Remove the route or pick a service in ${node.name}'s Networking tab.`,
        docsUrl: PROXY_DOCS[node.engine],
        symptom: symptom(run, 'reset'),
      },
    );
  }
  addRouteHop(run, node, route, target, routeText);
  run.upstream = true;
  return proxyUpstream(run, node, target, route.targetPort);
}

/**
 * What the first proxy of a request offers on 443: Cloudflare's edge or a direct client starts a
 * TLS handshake before any route is looked at. Returns an outcome only when it fails.
 */
function presentCertificate(run: Run, node: ProxyNode): TraceOutcome | null {
  if (run.proxyDepth !== 1 || run.upstream || node.engine === 'cloudflared') return null;
  if (run.target.scheme !== 'https') return null;
  const at = serviceAt(node);
  if (node.tls === 'off') {
    return block(
      run,
      'proxy',
      `${node.name} serves no TLS on ${String(run.target.port)}`,
      run.edge === null
        ? `The client starts a TLS handshake, but ${node.name} speaks plain HTTP on this port.`
        : `Cloudflare is configured to use HTTPS to the origin, but ${node.name} answers the handshake with plain HTTP: Error 525.`,
      {
        at,
        fix:
          run.edge === null
            ? `Give ${node.name} a certificate (TLS on the origin in its Networking tab), or use http://.`
            : `Give ${node.name} a certificate (a Cloudflare Origin CA one is enough), or switch the zone to Flexible.`,
        docsUrl: CLOUDFLARE_DOCS.error525,
        symptom: symptom(run, 'tls'),
      },
    );
  }
  if (node.tls === 'auto') return run.edge === null ? missingCertificate(run, node) : null;
  if (run.edge === null) {
    addHop(
      run,
      'proxy',
      'warn',
      `${node.name} presents a certificate your client won't trust`,
      node.tls === 'origin-ca'
        ? 'A Cloudflare Origin CA certificate is trusted only by Cloudflare, so a direct client gets: curl: (60) SSL certificate problem: unable to get local issuer certificate.'
        : 'A self-signed certificate is trusted by nobody, so a direct client gets: curl: (60) SSL certificate problem: self-signed certificate.',
      {
        at,
        fix: 'Reach the site through Cloudflare, or use a certificate from a public CA.',
        docsUrl: CLOUDFLARE_DOCS.originCa,
      },
    );
    return null;
  }
  if (node.tls === 'internal') {
    if (run.edge.sslMode === 'strict') {
      return block(
        run,
        'proxy',
        `${node.name} presents a self-signed certificate`,
        'Full (strict) validates the origin certificate against a public CA or Cloudflare Origin CA, and a self-signed one is neither: Error 526.',
        {
          at,
          fix: 'Install a Cloudflare Origin CA certificate (or a public one) on the origin, or use Full if self-signed is acceptable.',
          docsUrl: CLOUDFLARE_DOCS.error526,
          symptom: symptom(run, 'cert'),
        },
      );
    }
    addHop(
      run,
      'proxy',
      'warn',
      `${node.name} presents a self-signed certificate`,
      'Full accepts any certificate, so this works, but Cloudflare no longer proves that it reached your server.',
      {
        at,
        fix: 'Switch to Full (strict) with a Cloudflare Origin CA certificate.',
        docsUrl: CLOUDFLARE_DOCS.strict,
      },
    );
  }
  return null;
}

const fakeCertificateSymptom = (controller: KubernetesCluster['ingressController']): string =>
  `curl: (60) SSL certificate problem: self-signed certificate (${controller === 'traefik' ? 'TRAEFIK DEFAULT CERT' : 'Kubernetes Ingress Controller Fake Certificate'})`;

/** A tls: auto proxy has no certificate until Let's Encrypt has validated the name. */
function missingCertificate(run: Run, node: ProxyNode): TraceOutcome | null {
  const { host } = run.target;
  const cluster = node.engine === 'ingress' ? clusterOf(run.graph, node) : null;
  if (cluster !== null && !cluster.kubernetes.certManager) {
    return block(
      run,
      'ingress',
      `${node.name} has no certificate for ${host}: ${cluster.name} has no cert-manager`,
      `Something has to request the certificate named in the Ingress's tls section and store it in the secret ${node.name}-tls. That is cert-manager's job, and ${cluster.name} does not run it, so the secret never appears and the ingress controller falls back to its built-in self-signed certificate.`,
      {
        at: serviceAt(node),
        fix: `Install cert-manager in ${cluster.name} and create a ClusterIssuer named letsencrypt (turn on cert-manager in the cluster settings).`,
        docsUrl: CERT_MANAGER_DOCS.install,
        symptom: fakeCertificateSymptom(cluster.kubernetes.ingressController),
      },
    );
  }
  const problem = acmeProblem(run.graph, node, host);
  if (problem === null) return null;
  const symptomByEngine: Partial<Record<ProxyNode['engine'], string>> = {
    caddy: `curl: (35) TLS alert, internal error (Caddy has no certificate for ${host})`,
    nginx: `nginx: [emerg] cannot load certificate "/etc/letsencrypt/live/${host}/fullchain.pem"`,
    traefik: 'curl: (60) SSL certificate problem: self-signed certificate (TRAEFIK DEFAULT CERT)',
  };
  return block(
    run,
    cluster === null ? 'proxy' : 'ingress',
    `${node.name} has no certificate for ${host}: Let's Encrypt could not validate it`,
    `${problem.error}. ${problem.detail} ${node.name} asks for the certificate with ${problem.challenge}.`,
    {
      at: serviceAt(node),
      fix: problem.fix,
      docsUrl: problem.docsUrl,
      symptom:
        cluster === null
          ? (symptomByEngine[node.engine] ?? symptom(run, 'tls'))
          : fakeCertificateSymptom(cluster.kubernetes.ingressController),
    },
  );
}

interface PoolMember {
  route: ProxyRoute;
  target: InfraNode;
}

/** Routes sharing host and path prefix with `route`, `route` first; one entry per distinct service. */
function poolOf(run: Run, node: ProxyNode, route: ProxyRoute): PoolMember[] {
  const members: PoolMember[] = [];
  const sameGroup = node.routes.filter(
    (other) => other.host === route.host && other.pathPrefix === route.pathPrefix,
  );
  for (const candidate of [route, ...sameGroup.filter((other) => other !== route)]) {
    const target = run.graph.nodes.find((n) => n.id === candidate.targetId);
    if (target !== undefined && !members.some((m) => m.target.id === target.id)) {
      members.push({ route: candidate, target });
    }
  }
  return members;
}

function addRouteHop(
  run: Run,
  node: ProxyNode,
  route: ProxyRoute,
  target: InfraNode,
  routeText: string,
): void {
  addHop(
    run,
    node.engine === 'ingress' ? 'ingress' : 'proxy',
    'pass',
    `${node.name} routes ${routeText} → ${target.name}:${String(route.targetPort)}`,
    `Matched on Host ${run.target.host} and path ${run.target.path}; the proxy now opens its own connection to ${target.name}.`,
    { at: serviceAt(node), docsUrl: PROXY_DOCS[node.engine] },
  );
}

/** Follows every member of a pool; the trace continues through the first reachable one. */
function balancedPool(
  run: Run,
  node: ProxyNode,
  members: PoolMember[],
  routeText: string,
): TraceOutcome {
  const attempts = members.map((member) => {
    const savedDepth = run.proxyDepth;
    const start = run.hops.length;
    run.upstream = true;
    const outcome = proxyUpstream(run, node, member.target, member.route.targetPort);
    const hops = run.hops.splice(start);
    run.proxyDepth = savedDepth;
    return { member, outcome, hops };
  });
  const chosen = attempts.find((attempt) => attempt.outcome.kind === 'reached') ?? attempts[0];
  if (chosen === undefined) throw new Error('A pool has at least two members');

  addRouteHop(run, node, chosen.member.route, chosen.member.target, routeText);
  addHop(
    run,
    'proxy',
    'pass',
    `${node.name} balances ${routeText} across ${String(members.length)} upstreams`,
    `Load-balanced (${node.loadBalancing.policy}) across ${members.map((m) => m.target.name).join(', ')}.`,
    { at: serviceAt(node), docsUrl: PROXY_DOCS[node.engine] },
  );
  if (chosen.outcome.kind === 'reached') {
    for (const attempt of attempts) {
      if (attempt.outcome.kind === 'reached') continue;
      const failure = attempt.hops.find((hop) => hop.status === 'fail');
      addHop(
        run,
        'proxy',
        'warn',
        `Pool member ${attempt.member.target.name} is unreachable`,
        `${node.name} would still send it a share of the requests. ${failure === undefined ? '' : `${failure.title}. ${failure.detail}`}`.trim(),
        {
          at: serviceAt(attempt.member.target),
          fix: failure?.fix ?? `Fix the path from ${node.name} to ${attempt.member.target.name}.`,
          docsUrl: failure?.docsUrl ?? PROXY_DOCS[node.engine],
        },
      );
    }
  }
  run.hops.push(...chosen.hops);
  return chosen.outcome;
}

/**
 * The private address a proxy on another server dials for an upstream, when the upstream
 * publishes the port on a network both servers share. Ingress proxies never use it.
 */
export function privateUpstream(
  graph: InfraGraph,
  from: ProxyNode,
  to: InfraNode,
  port: number,
): { ip: string; hostPort: number } | null {
  if (from.engine === 'ingress') return null;
  const fromHost = graph.hosts.find((h) => h.id === from.placement?.hostId);
  const toHost = graph.hosts.find((h) => h.id === to.placement?.hostId);
  if (fromHost === undefined || toHost === undefined || fromHost.id === toHost.id) return null;
  for (const iface of toHost.interfaces) {
    if (!fromHost.interfaces.some((ours) => ours.networkId === iface.networkId)) continue;
    const publish = to.placement?.publish.find(
      (p) =>
        p.protocol === 'tcp' &&
        p.containerPort === port &&
        (p.hostAddress === iface.ip || p.hostAddress === '0.0.0.0'),
    );
    if (publish !== undefined) return { ip: iface.ip, hostPort: publish.hostPort };
  }
  return null;
}

/**
 * A proxy on another server can't use Docker DNS, but it can dial the upstream's
 * private address, as `reverse_proxy 10.0.0.3:3000` does, when the upstream
 * publishes the port there. Anything else keeps the Docker DNS explanation.
 */
function proxyUpstream(run: Run, from: ProxyNode, to: InfraNode, port: number): TraceOutcome {
  if (from.engine === 'ingress') return ingressUpstream(run, from, to, port);
  const address = privateUpstream(run.graph, from, to, port);
  if (address === null) return dockerDns(run, from, to, port, 'http');
  const saved = run.target;
  run.target = { ...saved, port: address.hostPort, scheme: 'http' };
  try {
    return connectByAddress(run, from, address.ip);
  } finally {
    run.target = saved;
  }
}

/** Step 9: a container reaches another by its service name. */
export function dockerDns(
  run: Run,
  from: InfraNode,
  to: InfraNode,
  port: number,
  scheme: TargetScheme,
): TraceOutcome {
  const at = serviceAt(to);
  const fromPlacement = from.placement;
  const toPlacement = to.placement;
  const fromHost = run.graph.hosts.find((h) => h.id === fromPlacement?.hostId);
  const toHost = run.graph.hosts.find((h) => h.id === toPlacement?.hostId);
  if (toPlacement === null || toHost === undefined) {
    return block(
      run,
      'docker-dns',
      `${to.name} isn't deployed`,
      'No container named like this exists.',
      {
        at,
        fix: `Place ${to.name} on a server in the Topology view or in its Deploy tab.`,
        symptom: symptom(run, 'dns'),
      },
    );
  }
  if (fromHost === undefined || fromPlacement === null) {
    return block(
      run,
      'docker-dns',
      `${from.name} isn't deployed`,
      'It has no network to send from.',
      {
        at: serviceAt(from),
        symptom: symptom(run, 'dns'),
      },
    );
  }

  if (clusterOf(run.graph, from) !== null || clusterOf(run.graph, to) !== null) {
    return k8sConnect(run, from, to, port, scheme);
  }

  if (fromHost.id !== toHost.id) {
    const shared = fromHost.interfaces
      .map((iface) => ({
        network: run.graph.networks.find((n) => n.id === iface.networkId),
        theirs: toHost.interfaces.find((other) => other.networkId === iface.networkId),
      }))
      .find((pair) => pair.network !== undefined && pair.theirs !== undefined);
    const fix =
      shared?.network !== undefined && shared.theirs !== undefined
        ? `Publish ${to.name}'s port on ${toHost.name}'s ${shared.network.name} address (${shared.theirs.ip}) and connect to ${shared.theirs.ip}:${String(port)} instead of the name.`
        : `Join both servers with a private network (WireGuard across providers), then connect by ${toHost.name}'s private IP. Or run both on one server.`;
    return block(
      run,
      'docker-dns',
      `Docker DNS can't see ${to.name} from ${from.name}`,
      `Docker's embedded DNS (127.0.0.11) only knows containers on the same Docker network on the same server. ${to.name} runs on ${toHost.name}, ${from.name} runs on ${fromHost.name}.`,
      { at, fix, docsUrl: DOCKER_DNS_DOCS, symptom: symptom(run, 'dns') },
    );
  }

  const sharedId = fromPlacement.dockerNetworkIds.find((id) =>
    toPlacement.dockerNetworkIds.includes(id),
  );
  if (sharedId === undefined) {
    return block(
      run,
      'docker-dns',
      `${from.name} and ${to.name} share no Docker network`,
      `Docker DNS only answers for containers on a network both of them joined. Both run on ${toHost.name}, but on different networks.`,
      {
        at,
        fix: 'Attach both to the same Docker network in their Deploy tabs.',
        docsUrl: DOCKER_DNS_DOCS,
        symptom: symptom(run, 'dns'),
      },
    );
  }
  const ip =
    containerAddresses(run.graph)
      .get(to.id)
      ?.find((entry) => entry.dockerNetworkId === sharedId)?.ip ?? to.name;
  const networkName = toHost.dockerNetworks.find((n) => n.id === sharedId)?.name ?? sharedId;
  addHop(
    run,
    'docker-dns',
    'pass',
    `${to.name} → ${ip} via Docker DNS on ${networkName}`,
    `${from.name} and ${to.name} share the Docker network ${networkName} on ${toHost.name}, so the name resolves.`,
    { at, docsUrl: DOCKER_DNS_DOCS },
  );
  return container(run, to, port, { via: 'docker-dns', scheme, ip });
}

const DOCKER_NETWORKS_DOCS = 'https://docs.docker.com/engine/network/';

const sharedDockerNetwork = (a: InfraNode, b: InfraNode): string | undefined =>
  a.placement !== null && b.placement !== null && a.placement.hostId === b.placement.hostId
    ? a.placement.dockerNetworkIds.find((id) => b.placement?.dockerNetworkIds.includes(id))
    : undefined;

/**
 * Docker DNS knows nothing about environments: it answers a name with every
 * container of that name on a shared network. The trace follows one of them,
 * preferring what the client's own environment would expect.
 */
export function dockerDnsByName(
  run: Run,
  client: InfraNode,
  name: string,
  port: number,
  scheme: TargetScheme,
): TraceOutcome | null {
  const candidates = run.graph.nodes.filter((node) => node.name === name);
  if (candidates.length === 0) return null;
  const sameEnvironment = (node: InfraNode): boolean => node.environmentId === client.environmentId;
  const visible = candidates.filter((node) => sharedDockerNetwork(client, node) !== undefined);
  const chosen =
    visible.find(sameEnvironment) ??
    visible[0] ??
    candidates.find(sameEnvironment) ??
    candidates[0];
  if (chosen === undefined) return null;

  const hopsBefore = run.hops.length;
  const outcome = dockerDns(run, client, chosen, port, scheme);
  if (visible.length < 2) return outcome;

  const passIndex = run.hops.findIndex(
    (hop, index) => index >= hopsBefore && hop.layer === 'docker-dns' && hop.status === 'pass',
  );
  const networkId = sharedDockerNetwork(client, chosen);
  const host = run.graph.hosts.find((h) => h.id === client.placement?.hostId);
  if (passIndex === -1 || networkId === undefined || host === undefined) return outcome;
  const networkName = host.dockerNetworks.find((n) => n.id === networkId)?.name ?? networkId;
  const labels = visible.map((node) => nodeLabel(run.graph, node));
  const joined =
    labels.length === 2
      ? labels.join(' and ')
      : `${labels.slice(0, -1).join(', ')} and ${labels.at(-1) ?? ''}`;
  run.hops.splice(passIndex + 1, 0, {
    layer: 'docker-dns',
    status: 'warn',
    title: `${name} matches ${String(visible.length)} containers`,
    detail: `${joined} share Docker network ${networkName} on ${host.name}. Docker's DNS returns every container with that name and the client picks one, so traffic can cross environments. Tracing ${nodeLabel(run.graph, chosen)}.`,
    fix: 'Give each environment its own Docker network on a shared server, the way Compose creates one per project.',
    docsUrl: DOCKER_NETWORKS_DOCS,
    at: serviceAt(chosen),
  });
  return outcome;
}
