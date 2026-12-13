import type { Cluster } from '../graph/kubernetes';
import type { Environment, InfraGraph, ProxyNode } from '../model/types';
import { acmeProblem, type AcmeProblem } from '../reachability/acme';
import { CERT_MANAGER_DOCS } from '../net/docs';
import { columns, hex } from './format';

export interface CertificateState {
  name: string;
  proxy: ProxyNode;
  hosts: string[];
  failing: { host: string; problem: AcmeProblem }[];
}

const isAutoIngress = (cluster: Cluster, node: InfraGraph['nodes'][number]): node is ProxyNode =>
  node.kind === 'proxy' &&
  node.engine === 'ingress' &&
  node.tls === 'auto' &&
  node.placement?.hostId === cluster.id;

/** The ClusterIssuer exists only because an Ingress references it, as in the generated manifests. */
export const hasClusterIssuer = (graph: InfraGraph, cluster: Cluster): boolean =>
  cluster.kubernetes.certManager && graph.nodes.some((node) => isAutoIngress(cluster, node));

/** cert-manager solves HTTP-01 by serving the token through the ingress controller; without one nothing answers on port 80. */
const noControllerProblem = (cluster: Cluster, host: string): AcmeProblem => {
  const url = `http://${host}/.well-known/acme-challenge/probe`;
  return {
    challenge: 'HTTP-01',
    error: `Waiting for HTTP-01 challenge propagation: failed to perform self check GET request '${url}': Get "${url}": connection refused`,
    detail: `${cluster.name} runs no ingress controller, so nothing listens on ports 80 and 443 to serve the challenge token.`,
    fix: `Install an ingress controller (nginx or traefik) in ${cluster.name}; cert-manager retries the challenge by itself.`,
    docsUrl: CERT_MANAGER_DOCS.http01,
  };
};

/** One Certificate per automatic-TLS Ingress, named after the secret cert-manager fills. */
export function certificatesOf(
  graph: InfraGraph,
  cluster: Cluster,
  environment: Environment,
): CertificateState[] {
  return graph.nodes
    .filter(
      (node): node is ProxyNode =>
        isAutoIngress(cluster, node) && node.environmentId === environment.id,
    )
    .map((proxy) => {
      const hosts = [
        ...new Set(proxy.routes.map((route) => route.host).filter((host) => host !== '')),
      ];
      const failing = hosts
        .filter((host) => !host.includes('*'))
        .flatMap((host) => {
          const problem =
            cluster.kubernetes.ingressController === null
              ? noControllerProblem(cluster, host)
              : acmeProblem(graph, proxy, host);
          return problem === null ? [] : [{ host, problem }];
        });
      return { name: `${proxy.name}-tls`, proxy, hosts, failing };
    });
}

export const clusterIssuerTable = (): string[][] => [
  ['NAME', 'READY', 'AGE'],
  ['letsencrypt', 'True', '2d'],
];

export const certificateTable = (certificates: CertificateState[]): string[][] => [
  ['NAME', 'READY', 'SECRET', 'AGE'],
  ...certificates.map((certificate) => [
    certificate.name,
    certificate.failing.length === 0 ? 'True' : 'False',
    certificate.name,
    '2d',
  ]),
];

export const challengeTable = (certificates: CertificateState[]): string[][] => [
  ['NAME', 'STATE', 'DOMAIN', 'AGE'],
  ...certificates.flatMap((certificate) =>
    certificate.failing.map(({ host }) => [
      `${certificate.name}-1-${hex(`${certificate.name}:${host}`, 10)}-${hex(`${host}:challenge`, 10)}`,
      'pending',
      host,
      '2d',
    ]),
  ),
];

export function describeCertificate(
  environment: Environment,
  certificate: CertificateState,
): string {
  const [failure] = certificate.failing;
  const lines = [
    `Name:         ${certificate.name}`,
    `Namespace:    ${environment.name}`,
    'Labels:       <none>',
    'Annotations:  <none>',
    'API Version:  cert-manager.io/v1',
    'Kind:         Certificate',
    'Spec:',
    '  Dns Names:',
    ...certificate.hosts.map((host) => `    ${host}`),
    '  Issuer Ref:',
    '    Group:      cert-manager.io',
    '    Kind:       ClusterIssuer',
    '    Name:       letsencrypt',
    `  Secret Name:  ${certificate.name}`,
    'Status:',
    '  Conditions:',
  ];
  if (failure === undefined) {
    lines.push(
      '    Reason:   Ready',
      '    Status:   True',
      '    Type:     Ready',
      '    Message:  Certificate is up to date and has not expired',
      'Events:',
      ...tableLines([
        ['Type', 'Reason', 'Age', 'From', 'Message'],
        [
          'Normal',
          'Issuing',
          '2d',
          'cert-manager-certificates-trigger',
          'Issuing certificate as Secret does not exist',
        ],
        [
          'Normal',
          'Issued',
          '2d',
          'cert-manager-certificates-issuing',
          'The certificate has been successfully issued',
        ],
      ]),
    );
    return lines.join('\n');
  }
  lines.push(
    '    Reason:   DoesNotExist',
    '    Status:   False',
    '    Type:     Ready',
    '    Message:  Issuing certificate as Secret does not exist',
    'Events:',
    ...tableLines([
      ['Type', 'Reason', 'Age', 'From', 'Message'],
      [
        'Normal',
        'Issuing',
        '2m',
        'cert-manager-certificates-trigger',
        'Issuing certificate as Secret does not exist',
      ],
      [
        'Normal',
        'Requested',
        '2m',
        'cert-manager-certificates-request-manager',
        'Created new CertificateRequest resource',
      ],
      ['Warning', 'Failed', '1m', 'cert-manager-challenges', failure.problem.error],
    ]),
  );
  return lines.join('\n');
}

const tableLines = (rows: string[][]): string[] =>
  columns(rows)
    .split('\n')
    .map((line) => `  ${line}`);
