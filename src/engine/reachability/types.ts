import type { HostId, NodeId } from '../model/types';

/**
 * Where a request starts. `internet` is "any address on the internet", so a
 * firewall only lets it through when a rule covers all of `0.0.0.0/0`;
 * `laptop` is one specific address, which is how "SSH only from my IP" works.
 */
export type TraceSource =
  | { kind: 'internet' }
  | { kind: 'laptop'; ip: string }
  | { kind: 'service'; nodeId: NodeId }
  /** A shell on the server itself, outside any container: no Docker DNS names, the server's own address. */
  | { kind: 'host'; hostId: HostId };

export type TargetScheme =
  'http' | 'https' | 'ssh' | 'tcp' | 'postgres' | 'mysql' | 'redis' | 'mongodb';

export interface ParsedTarget {
  scheme: TargetScheme;
  /** Lower-cased host name or IPv4 literal, without user info. */
  host: string;
  port: number;
  /** Starts with `/`; `/` when the target has no path. */
  path: string;
  /** Credential-free form for display: `postgres://postgres:5432/app`. */
  display: string;
}

export interface TraceRequest {
  source: TraceSource;
  /** What the user typed: `https://api.example.com/users`, `ssh root@203.0.113.2`, `postgres:5432`. */
  target: string;
  /** `acme`: a Let's Encrypt validation probe, which the first proxy answers itself instead of routing it upstream. */
  purpose?: 'acme';
}

export type HopLayer =
  | 'client'
  | 'dns'
  | 'cdn'
  | 'routing'
  | 'cloud-firewall'
  | 'load-balancer'
  | 'tunnel'
  | 'host-firewall'
  | 'listener'
  | 'docker-publish'
  | 'docker-dns'
  | 'docker-network'
  | 'k8s-service'
  | 'network-policy'
  | 'ingress'
  | 'proxy'
  | 'container';

export type HopStatus = 'pass' | 'warn' | 'fail';

/** What a hop is about, so the UI can select or highlight it. */
export type TraceLocation =
  | { type: 'service'; id: NodeId }
  | { type: 'host'; id: HostId }
  | { type: 'network'; id: string }
  | { type: 'dnsZone'; id: string };

export interface TraceHop {
  layer: HopLayer;
  status: HopStatus;
  /** One line, e.g. `Security group on app-1 allows 443/tcp from 0.0.0.0/0`. */
  title: string;
  /** Why this hop passed or failed, in plain words. */
  detail: string;
  /** How to fix it; `null` on a clean pass. */
  fix: string | null;
  docsUrl: string | null;
  at: TraceLocation | null;
}

export type TraceOutcome =
  | { kind: 'reached'; target: { type: 'service'; id: NodeId } | { type: 'host'; id: HostId } }
  /**
   * `symptom` is what the client actually sees, so the user learns to read
   * real errors: `curl: (28) Connection timed out`, `Error 522`, `502 Bad Gateway`.
   */
  | { kind: 'blocked'; symptom: string }
  | { kind: 'invalid'; reason: string };

export interface TraceResult {
  request: TraceRequest;
  target: ParsedTarget | null;
  hops: TraceHop[];
  outcome: TraceOutcome;
}

export interface TargetSuggestion {
  /** `DATABASE_URL`, `api.example.com`, `SSH to app-1`. */
  label: string;
  target: string;
}

export type MatrixAccess = 'docker-dns' | 'private-network' | 'public' | 'via-proxy';

export interface MatrixColumn {
  nodeId: NodeId;
  port: number;
}

export interface MatrixCell {
  /** Strongest way the source gets in; `null` means it can't. */
  access: MatrixAccess | null;
  /** A request that demonstrates `access`, to open in the trace panel. */
  request: TraceRequest | null;
}

export interface ReachabilityMatrix {
  /** `internet` first, then every placed service in graph order. */
  sources: TraceSource[];
  /** Every placed service × every port it listens on, graph order. */
  columns: MatrixColumn[];
  /** `cells[row][column]`; a service's own columns are `null` in its row. */
  cells: (MatrixCell | null)[][];
}
