import { resolveDnsName } from '../graph/derived';
import { clusterOf } from '../graph/kubernetes';
import type { InfraGraph, ProxyNode } from '../model/types';
import { CERT_MANAGER_DOCS } from '../net/docs';
import { parseIpv4 } from '../net/ipv4';
import { bestRoute } from './upstream';
import { trace } from './trace';
import type { TraceRequest, TraceResult } from './types';

const CHALLENGE_DOCS = 'https://letsencrypt.org/docs/challenge-types/';
const ACME_PATH = '/.well-known/acme-challenge/probe';

export interface AcmeProblem {
  challenge: 'HTTP-01' | 'HTTP-01 and TLS-ALPN-01';
  /** The error Let's Encrypt reports to the ACME client. */
  error: string;
  detail: string;
  fix: string;
  docsUrl: string;
}

const cache = new WeakMap<InfraGraph, Map<string, AcmeProblem | null>>();

const fromLetsEncrypt = (target: string): TraceRequest => ({
  source: { kind: 'internet' },
  target,
  purpose: 'acme',
});

function reachesProxy(result: TraceResult, proxy: ProxyNode): boolean {
  const { outcome } = result;
  return (
    outcome.kind === 'reached' &&
    outcome.target.type === 'service' &&
    outcome.target.id === proxy.id
  );
}

function describeFailure(
  graph: InfraGraph,
  proxy: ProxyNode,
  host: string,
  result: TraceResult,
  challenge: AcmeProblem['challenge'],
): AcmeProblem {
  const last = result.hops.at(-1);
  const ip = resolveDnsName(graph, host).addresses[0] ?? host;
  const proxyIp = graph.hosts.find((h) => h.id === proxy.placement?.hostId)?.publicIp;
  const repoint = `Point the DNS record for ${host} at the server that runs ${proxy.name}${proxyIp == null ? '' : ` (${proxyIp})`}.`;
  const { outcome } = result;
  const why = last === undefined ? '' : `${last.title}. ${last.detail}`;
  const ingress = proxy.engine === 'ingress';
  const docsUrl = ingress ? CERT_MANAGER_DOCS.http01 : CHALLENGE_DOCS;
  // The real self-check runs from inside the cluster; the public path is the closest approximation here.
  const selfCheck = (cause: string): string => {
    const url = `http://${host}${ACME_PATH}`;
    return `Waiting for HTTP-01 challenge propagation: failed to perform self check GET request '${url}': Get "${url}": ${cause}`;
  };

  if (outcome.kind === 'reached') {
    const other =
      outcome.target.type === 'service'
        ? graph.nodes.find((node) => node.id === outcome.target.id)?.name
        : undefined;
    return {
      challenge,
      error: ingress
        ? "Waiting for HTTP-01 challenge propagation: wrong status code '404', expected '200'"
        : `urn:ietf:params:acme:error:unauthorized :: ${ip}: Invalid response from http://${host}${ACME_PATH}: 404`,
      detail: `${host} resolves to ${ip}, which answered the challenge, but ${other ?? 'something'} other than ${proxy.name} did, so it cannot prove control of the name.`,
      fix: repoint,
      docsUrl,
    };
  }
  const symptom = outcome.kind === 'blocked' ? outcome.symptom : '';
  if (last?.layer === 'dns') {
    return {
      challenge,
      error: ingress
        ? selfCheck(`dial tcp: lookup ${host} on 10.43.0.10:53: no such host`)
        : `urn:ietf:params:acme:error:dns :: DNS problem: NXDOMAIN looking up A for ${host} - check that a DNS record exists for this domain`,
      detail: why,
      fix: last.fix ?? `Add an A record for ${host} that points at ${proxy.name}'s server.`,
      docsUrl,
    };
  }
  if (/timed out|ETIMEDOUT/.test(symptom)) {
    return {
      challenge,
      error: ingress
        ? selfCheck(`dial tcp ${ip}:80: i/o timeout`)
        : `urn:ietf:params:acme:error:connection :: ${ip}: Timeout during connect (likely firewall problem)`,
      detail: why,
      fix: last?.layer === 'routing' ? repoint : (last?.fix ?? repoint),
      docsUrl,
    };
  }
  return {
    challenge,
    error: ingress
      ? selfCheck(`dial tcp ${ip}:80: connect: connection refused`)
      : `urn:ietf:params:acme:error:connection :: ${ip}: Connection refused`,
    detail: why,
    fix: last?.fix ?? repoint,
    docsUrl,
  };
}

/**
 * Why Let's Encrypt can't issue the certificate that `proxy` (tls: auto) needs for `host`, or `null`.
 * Proxied Cloudflare records are skipped: the edge holds the public certificate, so the origin never validates.
 */
export function acmeProblem(graph: InfraGraph, proxy: ProxyNode, host: string): AcmeProblem | null {
  if (proxy.engine === 'ingress') {
    const cluster = clusterOf(graph, proxy);
    if (cluster === null || !cluster.kubernetes.certManager) return null;
    if (cluster.kubernetes.ingressController === null) return null;
  } else if (proxy.engine !== 'caddy' && proxy.engine !== 'nginx' && proxy.engine !== 'traefik') {
    return null;
  }
  if (proxy.tls !== 'auto' || proxy.placement === null || parseIpv4(host) !== null) return null;
  const route = bestRoute(proxy, host, '/');
  if (route === null || route.host === '') return null;

  const key = `${proxy.id}\n${host}`;
  let perGraph = cache.get(graph);
  if (perGraph === undefined) {
    perGraph = new Map();
    cache.set(graph, perGraph);
  }
  if (perGraph.has(key)) return perGraph.get(key) ?? null;

  const problem = computeProblem(graph, proxy, host);
  perGraph.set(key, problem);
  return problem;
}

function computeProblem(graph: InfraGraph, proxy: ProxyNode, host: string): AcmeProblem | null {
  if (resolveDnsName(graph, host).steps.some((step) => step.record.proxied)) return null;

  const http = trace(graph, fromLetsEncrypt(`http://${host}${ACME_PATH}`));
  if (reachesProxy(http, proxy)) return null;
  if (proxy.engine !== 'caddy') return describeFailure(graph, proxy, host, http, 'HTTP-01');

  const alpn = trace(graph, fromLetsEncrypt(`https://${host}/`));
  if (reachesProxy(alpn, proxy)) return null;
  return describeFailure(graph, proxy, host, http, 'HTTP-01 and TLS-ALPN-01');
}
