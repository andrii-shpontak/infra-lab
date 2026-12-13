import {
  containerAddresses,
  hostByEndpoint,
  hostByPublicIp,
  resolveDnsName,
  zoneFor,
} from '../graph/derived';
import { defaultCloudflareSettings } from '../model/defaults';
import type {
  CloudflareSettings,
  DnsZone,
  Host,
  InfraGraph,
  InfraNode,
  PrivateNetwork,
  ProxyNode,
} from '../model/types';
import {
  CLOUDFLARE_HTTPS_PORTS,
  CLOUDFLARE_HTTP_PORTS,
  CLOUDFLARE_IPV4_RANGES,
} from '../net/cloudflare';
import { CLOUDFLARE_DOCS } from '../net/docs';
import { cidrContains, isPrivateIpv4, parseIpv4, rangesCover } from '../net/ipv4';
import { HOST_PROVIDERS } from '../providers';
import { isCluster, kubernetesAddresses } from '../graph/kubernetes';
import { arrive } from './arrive';
import { egress, endpointArrive, inboundFromInternet, outboundToInternet } from './aws';
import { firewallAllows } from './cloudFirewall';
import { clusterEgressOrigin, kubeDns, routeToCluster, senderOrigin } from './cluster';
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
import type { SymptomStyle } from './symptoms';
import { parseTarget } from './target';
import type { TraceLocation, TraceOutcome, TraceRequest, TraceResult } from './types';
import { container, dockerDnsByName, enterProxy } from './upstream';

const DNS_DOCS = 'https://developers.cloudflare.com/dns/manage-dns-records/';
const CLOUDFLARE_PORTS_DOCS =
  'https://developers.cloudflare.com/fundamentals/reference/network-ports/';
const WIREGUARD_DOCS = 'https://www.wireguard.com/quickstart/';

const originOf = (ranges: string[], label: string, host: Host | null = null): Origin => ({
  ranges,
  label,
  cidrText: ranges[0] ?? '0.0.0.0/0',
  cloudflare: false,
  securityGroup: null,
  host,
});

const CLOUDFLARE_ORIGIN: Origin = {
  ranges: [...CLOUDFLARE_IPV4_RANGES],
  label: 'Cloudflare',
  cidrText: 'each range listed at https://www.cloudflare.com/ips/',
  cloudflare: true,
  securityGroup: null,
  host: null,
};

function clientStyle(request: TraceRequest, scheme: string): SymptomStyle {
  if (request.source.kind === 'service') return 'node';
  if (scheme === 'ssh') return 'ssh';
  return scheme === 'http' || scheme === 'https' ? 'curl' : 'nc';
}

export function trace(graph: InfraGraph, request: TraceRequest): TraceResult {
  const parsed = parseTarget(request.target);
  const invalid = (reason: string): TraceResult => ({
    request,
    target: typeof parsed === 'string' ? null : parsed,
    hops: [],
    outcome: { kind: 'invalid', reason },
  });
  if (typeof parsed === 'string') return invalid(parsed);

  const { source } = request;
  if (source.kind === 'laptop' && parseIpv4(source.ip) === null) {
    return invalid(`"${source.ip}" isn't a valid IPv4 address for your laptop.`);
  }
  const sourceNode =
    source.kind === 'service' ? graph.nodes.find((node) => node.id === source.nodeId) : undefined;
  if (source.kind === 'service' && sourceNode === undefined) {
    return invalid("The source service doesn't exist.");
  }

  const run: Run = {
    graph,
    target: parsed,
    hops: [],
    style: clientStyle(request, parsed.scheme),
    upstream: false,
    proxyDepth: 0,
    albTarget: false,
    edge: null,
    acme: request.purpose === 'acme',
  };
  const outcome = start(run, source, sourceNode);
  return { request, target: parsed, hops: run.hops, outcome };
}

function start(
  run: Run,
  source: TraceRequest['source'],
  sourceNode: InfraNode | undefined,
): TraceOutcome {
  if (source.kind === 'internet') {
    addHop(
      run,
      'client',
      'pass',
      'Client on the internet (any address)',
      'The request starts outside your servers.',
    );
    return resolveName(run, {
      node: null,
      host: null,
      origin: originOf(['0.0.0.0/0'], 'the whole internet'),
    });
  }
  if (source.kind === 'laptop') {
    addHop(
      run,
      'client',
      'pass',
      `Your laptop (${source.ip})`,
      'Firewalls see exactly this address.',
    );
    return resolveName(run, {
      node: null,
      host: null,
      origin: originOf([`${source.ip}/32`], `your laptop (${source.ip})`),
    });
  }
  if (source.kind === 'host') {
    const shellHost = run.graph.hosts.find((h) => h.id === source.hostId);
    if (shellHost === undefined)
      return { kind: 'invalid', reason: "The source server doesn't exist." };
    addHop(
      run,
      'client',
      'pass',
      `Shell on ${shellHost.name}${shellHost.publicIp === null ? '' : ` (${shellHost.publicIp})`}`,
      'The request starts on the server itself, outside any container.',
      { at: hostAt(shellHost) },
    );
    return resolveName(run, {
      node: null,
      host: shellHost,
      origin: egressOrigin(run.graph, shellHost),
    });
  }
  if (sourceNode === undefined)
    return { kind: 'invalid', reason: "The source service doesn't exist." };

  const host = run.graph.hosts.find((h) => h.id === sourceNode.placement?.hostId);
  if (host === undefined) {
    return block(
      run,
      'client',
      `${sourceNode.name} isn't deployed`,
      'It has no server and no network to send from.',
      {
        at: serviceAt(sourceNode),
        fix: 'Place it on a server in the Topology view or in its Deploy tab.',
        symptom: `Nothing runs: ${sourceNode.name} isn't deployed.`,
      },
    );
  }
  const containerIp = containerAddresses(run.graph).get(sourceNode.id)?.[0]?.ip;
  addHop(
    run,
    'client',
    'pass',
    `${sourceNode.name} on ${host.name}${containerIp === undefined ? '' : ` (${containerIp})`}`,
    'The request starts inside this container.',
    { at: serviceAt(sourceNode) },
  );
  return resolveName(run, { node: sourceNode, host, origin: egressOrigin(run.graph, host) });
}

/** What the internet sees of a connection that leaves `host`. */
function egressOrigin(graph: InfraGraph, host: Host | null): Origin {
  if (isCluster(host)) return clusterEgressOrigin(graph, host);
  return host?.publicIp == null
    ? originOf(['0.0.0.0/0'], 'the whole internet', host)
    : originOf([`${host.publicIp}/32`], `${host.name} (${host.publicIp})`, host);
}

function localhost(run: Run, client: Client): TraceOutcome {
  const { port, scheme } = run.target;
  if (client.node === null) {
    return block(
      run,
      'routing',
      'localhost is your own machine',
      'localhost never leaves the client, so nothing in this project can answer it.',
      {
        fix: "Use the server's public IP or a DNS name instead.",
        symptom: symptom(run, 'refused', '127.0.0.1'),
      },
    );
  }
  addHop(
    run,
    'routing',
    'pass',
    'localhost inside a container is the container itself',
    `It is not the server and not the other containers, so only ${client.node.name}'s own ports answer.`,
    { at: serviceAt(client.node) },
  );
  return container(run, client.node, port, { via: 'loopback', scheme, ip: '127.0.0.1' });
}

function nxdomainDetail(run: Run, host: string): string {
  if (run.graph.nodes.some((node) => node.name === host)) {
    return `${host} is a Docker service name. Docker's embedded DNS answers it only for containers on the same Docker network on the same server; the rest of the world has never heard of it.`;
  }
  if (run.graph.hosts.some((h) => h.name === host)) {
    return `${host} is a server's name in this project, not a DNS name. Nothing resolves it unless you add a record.`;
  }
  const zone = zoneFor(run.graph, host);
  return zone === null
    ? `No DNS zone in this project covers ${host}.`
    : `The ${zone.domain} zone has no record for ${host}.`;
}

const TUNNEL_SUFFIX = '.cfargotunnel.com';

const tunnelIdOf = (name: string): string | null =>
  name.endsWith(TUNNEL_SUFFIX) ? name.slice(0, -TUNNEL_SUFFIX.length) : null;

/** Step 2: from the typed name to an address. */
function resolveName(run: Run, client: Client): TraceOutcome {
  const { host, port, scheme } = run.target;
  const ipLiteral = parseIpv4(host) !== null;
  if (host === 'localhost' || (ipLiteral && host.startsWith('127.'))) return localhost(run, client);
  if (ipLiteral) return route(run, host, client);

  if (client.node !== null) {
    const byName = isCluster(client.host)
      ? kubeDns(run, client.node, host, port, scheme)
      : dockerDnsByName(run, client.node, host, port, scheme);
    if (byName !== null) return byName;
  }

  const managed = hostByEndpoint(run.graph, host);
  if (managed !== null) {
    addHop(
      run,
      'dns',
      'pass',
      `${host} is the endpoint of ${managed.name}`,
      'AWS publishes this name in its own DNS: it answers with private addresses inside the VPC and, for a public ALB or a publicly accessible database, public ones outside.',
      { at: hostAt(managed), docsUrl: DNS_DOCS },
    );
    return endpointArrive(run, managed, client);
  }

  const resolution = resolveDnsName(run.graph, host);
  const lastZone = resolution.steps.at(-1)?.zoneId ?? zoneFor(run.graph, host)?.id;
  const at = lastZone === undefined ? null : ({ type: 'dnsZone', id: lastZone } as const);
  const { problem } = resolution;
  const dnsFail = (title: string, detail: string, fix?: string): TraceOutcome =>
    block(run, 'dns', title, detail, {
      at,
      fix,
      docsUrl: DNS_DOCS,
      symptom: symptom(run, 'dns'),
    });

  const chain = resolution.steps
    .filter((step) => step.record.type === 'CNAME')
    .map((step) => `${step.fqdn} → ${step.record.value}`);
  const ttl = resolution.steps.at(-1)?.record.ttl;
  const details = [
    chain.length > 0 ? `CNAME chain: ${chain.join(', ')}.` : null,
    ttl === undefined ? null : `TTL ${ttl === 1 ? 'auto' : `${String(ttl)}s`}.`,
    resolution.addresses.length > 1
      ? `Round-robin across ${String(resolution.addresses.length)} addresses; tracing the first.`
      : null,
  ].filter((part) => part !== null);
  const proxiedStep = resolution.steps.find((step) => step.record.proxied);
  const edgeZone =
    proxiedStep === undefined
      ? undefined
      : run.graph.dnsZones.find((zone) => zone.id === proxiedStep.zoneId);

  if (problem?.kind === 'external') {
    const tunnelId = tunnelIdOf(problem.target);
    const endpointHost = hostByEndpoint(run.graph, problem.target);
    if (tunnelId !== null) return tunnelName(run, client, host, tunnelId, details, at, edgeZone);
    if (endpointHost !== null) {
      if (edgeZone !== undefined) {
        addHop(
          run,
          'dns',
          'pass',
          `${host} → Cloudflare (proxied)`,
          `Cloudflare answers with its own edge IPs and hides the origin ${problem.target}. ${details.join(' ')}`,
          { at, docsUrl: DNS_DOCS },
        );
        return cloudflare(run, edgeZone, at, client, { kind: 'endpoint', host: endpointHost });
      }
      addHop(run, 'dns', 'pass', `${host} → ${problem.target}`, details.join(' '), {
        at,
        docsUrl: DNS_DOCS,
      });
      return endpointArrive(run, endpointHost, client);
    }
    return dnsFail(
      `${host} doesn't resolve`,
      `${host} is a CNAME to ${problem.target}, outside this project's zones; the trace can't follow it.`,
    );
  }
  if (problem?.kind === 'nxdomain') {
    if (client.node !== null && zoneFor(run.graph, host) === null && host.includes('.')) {
      addHop(
        run,
        'dns',
        'pass',
        `${host} resolves through public DNS`,
        'No zone of this project covers the name, so it is a service somewhere on the internet that the lab does not simulate.',
        { docsUrl: DNS_DOCS },
      );
      return egress(run, client);
    }
    return dnsFail(
      `${host} doesn't resolve`,
      nxdomainDetail(run, host),
      `Add an A record for ${host} in a DNS zone, or connect by IP.`,
    );
  }
  if (problem?.kind === 'cname-loop') {
    return dnsFail(
      `${host} doesn't resolve`,
      `CNAME loop: ${problem.chain.join(' → ')}.`,
      'Break the loop by pointing one CNAME at an A record.',
    );
  }
  const [ip] = resolution.addresses;
  if (ip === undefined) {
    return dnsFail(
      `${host} doesn't resolve`,
      `${host} has no A record.`,
      `Add an A record for ${host}.`,
    );
  }

  if (resolution.proxied) {
    addHop(
      run,
      'dns',
      'pass',
      `${host} → Cloudflare (proxied)`,
      `Cloudflare answers with its own edge IPs and hides the origin ${ip}. ${details.join(' ')}`,
      { at, docsUrl: DNS_DOCS },
    );
    return cloudflare(run, edgeZone, at, client, { kind: 'ip', ip });
  }
  addHop(run, 'dns', 'pass', `${host} → ${ip}`, details.join(' '), { at, docsUrl: DNS_DOCS });
  return route(run, ip, client);
}

/** A CNAME to `<tunnel id>.cfargotunnel.com`: only Cloudflare's proxy can carry it into the tunnel. */
function tunnelName(
  run: Run,
  client: Client,
  host: string,
  tunnelId: string,
  details: (string | null)[],
  at: TraceLocation | null,
  zone: DnsZone | undefined,
): TraceOutcome {
  if (zone === undefined) {
    return block(
      run,
      'dns',
      `${host} points at a tunnel but is not proxied`,
      `${tunnelId}${TUNNEL_SUFFIX} is not an address anything on the internet can route to. It works only as a proxied (orange cloud) record that Cloudflare itself answers.`,
      {
        at,
        fix: 'Turn Proxied on for this record.',
        docsUrl: CLOUDFLARE_DOCS.tunnelDns,
        symptom: symptom(run, 'timeout'),
      },
    );
  }
  addHop(
    run,
    'dns',
    'pass',
    `${host} → Cloudflare (proxied, tunnel ${tunnelId.slice(0, 8)}…)`,
    `The CNAME points at the tunnel, so Cloudflare answers with its own edge IPs. ${details.filter((part) => part !== null).join(' ')}`,
    { at, docsUrl: CLOUDFLARE_DOCS.tunnelDns },
  );
  return cloudflare(run, zone, at, client, { kind: 'tunnel', id: tunnelId });
}

type EdgeOrigin =
  { kind: 'ip'; ip: string } | { kind: 'endpoint'; host: Host } | { kind: 'tunnel'; id: string };

const HTTPS_TO_HTTP_PORT: Readonly<Record<number, number>> = { 443: 80, 8443: 8080 };
const HTTP_TO_HTTPS_PORT: Readonly<Record<number, number>> = { 80: 443, 8080: 8443 };

/** Rules match what the client looks like: a laptop by its address, the open internet only by a rule that covers it all. */
function wafMatches(
  rule: CloudflareSettings['wafRules'][number],
  path: string,
  client: Client,
): boolean {
  if (!path.startsWith(rule.pathPrefix)) return false;
  if (rule.sourceCidr === '') return true;
  const range = client.origin.ranges[0] ?? '0.0.0.0/0';
  if (range === '0.0.0.0/0') return rangesCover([rule.sourceCidr], [range]);
  return cidrContains(rule.sourceCidr, range.split('/')[0] ?? '');
}

/** Step 3: a proxied record sends the request through Cloudflare's edge first. */
function cloudflare(
  run: Run,
  zone: DnsZone | undefined,
  at: TraceLocation | null,
  client: Client,
  origin: EdgeOrigin,
): TraceOutcome {
  const settings = zone?.cloudflare ?? defaultCloudflareSettings();
  const { scheme, port, path } = run.target;
  const web = scheme === 'http' || scheme === 'https';
  const allowed = [...CLOUDFLARE_HTTP_PORTS, ...CLOUDFLARE_HTTPS_PORTS].includes(port);
  if (!web || !allowed) {
    return block(
      run,
      'cdn',
      `Cloudflare doesn't proxy ${scheme} on port ${String(port)}`,
      'The proxy only forwards HTTP and HTTPS on specific ports. Everything else sent to a proxied name goes nowhere.',
      {
        at,
        fix: "Connect to the server's IP, or add a separate DNS-only record (grey cloud), e.g. ssh.<zone>.",
        docsUrl: CLOUDFLARE_PORTS_DOCS,
        symptom: symptom(run, 'timeout'),
      },
    );
  }
  run.style = 'cloudflare';

  if (scheme === 'http' && settings.alwaysUseHttps) {
    const securePort = HTTP_TO_HTTPS_PORT[port] ?? 443;
    addHop(
      run,
      'cdn',
      'warn',
      'Always Use HTTPS answers 301 to https://',
      `Cloudflare redirects every http:// request to https://${run.target.host}/ at the edge, before it reaches the origin. The trace continues as the browser follows the redirect.`,
      { at, docsUrl: CLOUDFLARE_DOCS.alwaysHttps },
    );
    run.target = { ...run.target, scheme: 'https', port: securePort };
  }
  if (run.target.scheme === 'https' && settings.sslMode === 'off') {
    const plainPort = HTTPS_TO_HTTP_PORT[run.target.port] ?? 80;
    addHop(
      run,
      'cdn',
      'warn',
      'SSL/TLS mode Off answers 301 to http://',
      `With the mode Off Cloudflare does not serve HTTPS: it redirects https:// visitor requests to http://${run.target.host}/ (Cloudflare's docs call this out). The browser follows the redirect and the trace continues over plain HTTP, with nothing encrypted.`,
      {
        at,
        fix: 'Switch the zone to Full (strict), or Flexible if the origin has no certificate.',
        docsUrl: CLOUDFLARE_DOCS.sslOff,
      },
    );
    run.target = { ...run.target, scheme: 'http', port: plainPort };
  }
  const clientScheme = run.target.scheme;
  const clientPort = run.target.port;

  const rule = settings.wafRules.find((candidate) => wafMatches(candidate, path, client));
  if (rule !== undefined) {
    const label = rule.description === '' ? `path ${rule.pathPrefix || '/'}` : rule.description;
    if (rule.action === 'skip') {
      addHop(
        run,
        'cdn',
        'pass',
        `WAF rule "${label}" skips the other checks`,
        'The first rule that matches decides. A Skip rule lets the request through without evaluating the rules below it.',
        { at, docsUrl: CLOUDFLARE_DOCS.waf },
      );
    } else {
      return block(
        run,
        'cdn',
        `WAF rule "${label}" ${rule.action === 'block' ? 'blocks' : 'challenges'} the request`,
        rule.action === 'block'
          ? 'Cloudflare evaluates its custom rules before it contacts your server, so the origin never sees this request and has nothing in its logs.'
          : 'Cloudflare answers with a challenge page (HTTP 403, cf-mitigated: challenge) before it contacts your server. A script such as curl cannot solve it, so it stops here; a browser visitor usually passes the challenge and the request then goes on to the origin.',
        {
          at,
          fix: `Change or delete the rule in the zone's WAF custom rules, or add a Skip rule above it for the clients that should pass.`,
          docsUrl: rule.action === 'block' ? CLOUDFLARE_DOCS.waf : CLOUDFLARE_DOCS.challenges,
          symptom: symptom(run, 'forbidden'),
        },
      );
    }
  }

  const cache = settings.cacheRules
    .filter((candidate) => path.startsWith(candidate.pathPrefix))
    .sort((a, b) => b.pathPrefix.length - a.pathPrefix.length)[0];
  if (cache !== undefined) {
    addHop(
      run,
      'cdn',
      'pass',
      `Served from Cloudflare's cache (HIT for ${String(cache.hitRatioPercent)}% of requests)`,
      `A cache rule for ${cache.pathPrefix || '/'} keeps responses at the edge for ${String(cache.edgeTtlSec)} s. A HIT never reaches your server; this trace continues to show what a MISS does.`,
      { at, docsUrl: CLOUDFLARE_DOCS.cache },
    );
  }

  if (origin.kind === 'tunnel') {
    addHop(
      run,
      'cdn',
      'pass',
      'Cloudflare edge → tunnel',
      'The edge hands the request to the tunnel that cloudflared opened outward. The SSL/TLS mode does not apply: the tunnel is always encrypted, and cloudflared forwards to the origin service named in its ingress rules.',
      { at, docsUrl: CLOUDFLARE_DOCS.tunnel },
    );
    return tunnelArrive(run, origin.id);
  }

  const toHttp = settings.sslMode === 'flexible' || settings.sslMode === 'off';
  const legScheme = toHttp ? 'http' : clientScheme;
  const legPort =
    toHttp && clientScheme === 'https'
      ? (HTTPS_TO_HTTP_PORT[clientPort] ?? clientPort)
      : clientPort;
  const target =
    origin.kind === 'ip'
      ? `origin ${origin.ip}`
      : `origin ${origin.host.endpoint ?? origin.host.name}`;
  const modeNote: Record<CloudflareSettings['sslMode'], string> = {
    off: 'Off: no encryption anywhere, plain HTTP to the origin.',
    flexible:
      'Flexible: HTTPS between the visitor and Cloudflare, but plain HTTP on port 80 to the origin; the second leg is readable on the internet.',
    full: 'Full: HTTPS to the origin on port 443; any certificate is accepted, even a self-signed one.',
    strict:
      'Full (strict): HTTPS to the origin on port 443, and the certificate must be valid: a public CA or a Cloudflare Origin CA certificate.',
  };
  addHop(
    run,
    'cdn',
    'pass',
    `Cloudflare edge → ${target} over ${legScheme.toUpperCase()} :${String(legPort)}`,
    `Cloudflare terminates the client's connection and opens its own to the origin. ${modeNote[settings.sslMode]} The origin sees Cloudflare's IPs, not the client's, so its firewall must allow https://www.cloudflare.com/ips/.`,
    {
      at,
      docsUrl: toHttp ? CLOUDFLARE_DOCS.flexible : CLOUDFLARE_DOCS.sslModes,
      ...(settings.sslMode === 'flexible'
        ? { fix: 'Prefer Full (strict) once the origin has a certificate.' }
        : {}),
    },
  );
  run.target = { ...run.target, scheme: legScheme, port: legPort };
  run.edge = { sslMode: settings.sslMode };
  const edgeClient: Client = { node: null, host: null, origin: CLOUDFLARE_ORIGIN };
  if (origin.kind === 'endpoint') return endpointArrive(run, origin.host, edgeClient);
  return route(run, origin.ip, edgeClient);
}

/** The tunnel connector is reached by its id, not by an address, so no firewall, port or publication is involved. */
function tunnelArrive(run: Run, tunnelId: string): TraceOutcome {
  const connector = run.graph.nodes.find(
    (node): node is ProxyNode =>
      node.kind === 'proxy' && node.engine === 'cloudflared' && node.id === tunnelId,
  );
  const host = run.graph.hosts.find((candidate) => candidate.id === connector?.placement?.hostId);
  if (connector === undefined || host === undefined) {
    const reason =
      connector === undefined
        ? `No cloudflared in this project owns the tunnel ${tunnelId}.`
        : `${connector.name} is not deployed on a server, so nothing holds the tunnel open.`;
    return block(
      run,
      'tunnel',
      'Error 1033: no connector is serving this tunnel',
      `${reason} The edge has nobody to hand the request to.`,
      {
        at: connector === undefined ? null : serviceAt(connector),
        fix:
          connector === undefined
            ? 'Point the CNAME at <cloudflared id>.cfargotunnel.com.'
            : `Place ${connector.name} on a server.`,
        docsUrl: CLOUDFLARE_DOCS.error1033,
        symptom: symptom(run, 'tunnel'),
      },
    );
  }
  addHop(
    run,
    'tunnel',
    'pass',
    `Through the outbound tunnel from cloudflared on ${host.name}: no inbound port is opened`,
    `${connector.name} dials out to Cloudflare and keeps the connection open, and requests travel back down it. The cloud firewall, ufw and published ports of ${host.name} are never consulted, so they can all be closed.`,
    { at: hostAt(host), docsUrl: CLOUDFLARE_DOCS.tunnelFirewall },
  );
  return enterProxy(run, connector);
}

/** A service dials `ip` the way a container does: out through its server, then the normal routing steps. */
export function connectByAddress(run: Run, from: InfraNode, ip: string): TraceOutcome {
  const host = run.graph.hosts.find((h) => h.id === from.placement?.hostId) ?? null;
  return route(run, ip, { node: from, host, origin: egressOrigin(run.graph, host) });
}

function networkName(run: Run, networkId: string): PrivateNetwork | undefined {
  return run.graph.networks.find((n) => n.id === networkId);
}

/** Step 4: where does this IP live? */
function route(run: Run, ip: string, client: Client): TraceOutcome {
  const { graph } = run;
  const { port } = run.target;

  if (ip.startsWith('127.')) return localhost(run, client);

  const clustered = routeToCluster(run, ip, client);
  if (clustered !== null) return clustered;

  const publicHost = hostByPublicIp(graph, ip);
  if (publicHost !== null) {
    addHop(
      run,
      'routing',
      'pass',
      `${ip} is ${publicHost.name}'s public IP`,
      'Traffic takes the public path, so the provider firewall applies.',
      { at: hostAt(publicHost) },
    );
    if (client.host !== null) {
      const stuck = outboundToInternet(run, client.host, false);
      if (stuck !== null) return stuck;
    }
    const unrouted = isCluster(publicHost) ? null : inboundFromInternet(run, publicHost);
    if (unrouted !== null) return unrouted;
    return arrive(run, publicHost, ip, client.origin, true);
  }

  const nodeAddresses = kubernetesAddresses(graph).nodes;
  const owners = graph.hosts.flatMap((host) => [
    ...host.interfaces.filter((iface) => iface.ip === ip).map((iface) => ({ host, iface })),
    ...(nodeAddresses.get(host.id) ?? []).flatMap((node) =>
      node.privateIface?.ip === ip && !host.interfaces.some((iface) => iface.ip === ip)
        ? [{ host, iface: node.privateIface }]
        : [],
    ),
  ]);
  const owner =
    owners.find((o) => client.host?.interfaces.some((i) => i.networkId === o.iface.networkId)) ??
    owners[0];
  if (owner !== undefined) return routePrivate(run, ip, client, owner.host, owner.iface.networkId);

  const containers = [...containerAddresses(graph)].flatMap(([nodeId, entries]) =>
    entries.filter((entry) => entry.ip === ip).map((entry) => ({ nodeId, entry })),
  );
  const found =
    containers.find(
      (c) => graph.nodes.find((n) => n.id === c.nodeId)?.placement?.hostId === client.host?.id,
    ) ?? containers[0];
  const node = graph.nodes.find((n) => n.id === found?.nodeId);
  const nodeHost = graph.hosts.find((h) => h.id === node?.placement?.hostId);
  if (found !== undefined && node !== undefined && nodeHost !== undefined) {
    const sameNetwork =
      client.node?.placement?.hostId === nodeHost.id &&
      client.node.placement.dockerNetworkIds.includes(found.entry.dockerNetworkId);
    if (!sameNetwork) {
      return block(
        run,
        'routing',
        `${ip} is a Docker-internal address of ${node.name} on ${nodeHost.name}`,
        'Only containers on the same Docker network on that server can reach it.',
        {
          at: serviceAt(node),
          fix: `Reach ${node.name} through a published port on ${nodeHost.name}.`,
          symptom: symptom(run, 'timeout', ip),
        },
      );
    }
    addHop(
      run,
      'docker-network',
      'warn',
      `Direct container IP of ${node.name}`,
      'Container IPs change whenever the container is recreated.',
      { at: serviceAt(node), fix: `Use the service name ${node.name} instead.` },
    );
    return container(run, node, port, { via: 'docker-network', scheme: run.target.scheme, ip });
  }

  return block(
    run,
    'routing',
    `No server in this project has ${ip}`,
    isPrivateIpv4(ip)
      ? 'No server has an interface with this address on any private network of the project.'
      : "If a DNS record points here it's stale: servers get new IPs, records don't follow.",
    { symptom: symptom(run, 'timeout', ip) },
  );
}

function routePrivate(
  run: Run,
  ip: string,
  client: Client,
  target: Host,
  networkId: string,
): TraceOutcome {
  const network = networkName(run, networkId);
  const networkLabel = network?.name ?? networkId;
  const sender = client.host;
  if (client.node === null || sender === null) {
    return block(
      run,
      'routing',
      `${ip} is a private address on ${networkLabel}`,
      "Private addresses aren't routable on the internet.",
      {
        at: network === undefined ? null : { type: 'network', id: network.id },
        fix: `Use ${target.name}'s public IP or a DNS record that points at it.`,
        symptom: symptom(run, 'timeout', ip),
      },
    );
  }
  const senderIface = sender.interfaces.find((iface) => iface.networkId === networkId);
  if (senderIface === undefined) {
    return block(
      run,
      'routing',
      `${sender.name} isn't on ${networkLabel}`,
      `${ip} only exists inside ${networkLabel}, and ${sender.name} has no interface there.`,
      {
        at: network === undefined ? null : { type: 'network', id: network.id },
        fix: `Attach ${sender.name} to ${networkLabel} in its Networks tab.`,
        symptom: symptom(run, 'timeout', ip),
      },
    );
  }
  const vpcOnAws = network?.kind === 'vpc' && target.provider === 'aws';
  const origin: Origin = {
    ...senderOrigin(run.graph, sender, senderIface),
    securityGroup: vpcOnAws && sender.provider === 'aws' ? sender.name : null,
  };
  const at = network === undefined ? null : ({ type: 'network', id: network.id } as const);
  if (sender.id === target.id) {
    addHop(
      run,
      'routing',
      'pass',
      `${ip} is ${target.name}'s own address on ${networkLabel}`,
      'The packet never leaves the server, so there is no tunnel and no cloud firewall.',
      { at: hostAt(target) },
    );
    return arrive(run, target, ip, origin, false);
  }

  const providerNote =
    vpcOnAws || HOST_PROVIDERS[target.provider].cloudFirewall === 'none'
      ? ''
      : ` ${HOST_PROVIDERS[target.provider].label} Cloud Firewalls only filter public traffic.`;
  addHop(
    run,
    'routing',
    'pass',
    `${sender.name} → ${target.name} over ${networkLabel} (${senderIface.ip} → ${ip})`,
    `Both servers have an interface in ${networkLabel}.${providerNote}`,
    { at },
  );
  if (network?.kind === 'wireguard') {
    const failed = tunnel(run, sender, target, network);
    if (failed !== null) return failed;
  }
  return arrive(run, target, ip, origin, vpcOnAws);
}

/** Step 5: the WireGuard handshake needs 51820/udp open on the endpoint. Returns an outcome only on failure. */
function tunnel(
  run: Run,
  sender: Host,
  receiver: Host,
  network: PrivateNetwork,
): TraceOutcome | null {
  const at = { type: 'network', id: network.id } as const;
  const endpoint = receiver.publicIp !== null ? receiver : sender.publicIp !== null ? sender : null;
  if (endpoint === null) {
    return block(
      run,
      'tunnel',
      `Neither ${sender.name} nor ${receiver.name} has a public IP`,
      'WireGuard peers need at least one endpoint they can reach.',
      {
        at,
        fix: 'Give one of the servers a public IP.',
        docsUrl: WIREGUARD_DOCS,
        symptom: symptom(run, 'timeout'),
      },
    );
  }
  const peer = endpoint.id === receiver.id ? sender : receiver;
  const ranges = [peer.publicIp === null ? '0.0.0.0/0' : `${peer.publicIp}/32`];
  const provider = HOST_PROVIDERS[endpoint.provider];
  const layers = [
    provider.cloudFirewall !== 'none' && endpoint.cloudFirewall.enabled
      ? { name: provider.cloudFirewallLabel ?? 'Cloud firewall', firewall: endpoint.cloudFirewall }
      : null,
    endpoint.hostFirewall.enabled ? { name: 'ufw', firewall: endpoint.hostFirewall } : null,
  ];
  for (const layer of layers) {
    if (layer === null || firewallAllows(layer.firewall, 51820, 'udp', ranges)) continue;
    return block(
      run,
      'tunnel',
      `WireGuard handshake can't reach ${endpoint.name}`,
      `Its ${layer.name} doesn't allow 51820/udp from ${peer.name} (${peer.publicIp ?? 'any address'}).`,
      {
        at,
        fix: `Allow 51820/udp from ${ranges[0] ?? '0.0.0.0/0'} in ${endpoint.name}'s ${layer.name}.`,
        docsUrl: WIREGUARD_DOCS,
        symptom: symptom(run, 'timeout'),
      },
    );
  }
  addHop(
    run,
    'tunnel',
    'pass',
    `WireGuard tunnel ${sender.name} ⇄ ${receiver.name} is up`,
    `Handshake over 51820/udp on ${endpoint.name}.`,
    { at, docsUrl: WIREGUARD_DOCS },
  );
  return null;
}
