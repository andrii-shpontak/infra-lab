import type { CloudflareSslMode, Host, InfraGraph, InfraNode } from '../model/types';
import {
  BAD_GATEWAY,
  GATEWAY_TIMEOUT,
  symptomText,
  type SymptomKind,
  type SymptomStyle,
} from './symptoms';
import type {
  HopLayer,
  HopStatus,
  ParsedTarget,
  TraceHop,
  TraceLocation,
  TraceOutcome,
} from './types';

/** Mutable state of one trace; every step appends hops and returns the final outcome. */
export interface Run {
  graph: InfraGraph;
  target: ParsedTarget;
  hops: TraceHop[];
  style: SymptomStyle;
  /** Set while a proxy talks to its upstream: every failure there is a 502 for the client. */
  upstream: boolean;
  proxyDepth: number;
  /** Set while an ALB connects to a target: a connection that times out is a 504, a refused one a 502. */
  albTarget: boolean;
  /** Set while the request is on the Cloudflare edge's connection to the origin. */
  edge: { sslMode: CloudflareSslMode } | null;
  /** Set for a Let's Encrypt validation probe. */
  acme: boolean;
}

/** Who the packet looks like to the first firewall it meets. */
export interface Origin {
  ranges: string[];
  /** How a rule would name it: `the whole internet`, `your laptop (192.0.2.10)`. */
  label: string;
  /** The CIDR to put in a fix. */
  cidrText: string;
  cloudflare: boolean;
  /** Name of the sending AWS server whose security group a rule may name as `sg:<name>`; only on private paths in a VPC. */
  securityGroup: string | null;
  /** The sending server for service sources; `null` for clients outside the project. */
  host: Host | null;
}

/** Who sends the request: a service in a container, or a client outside the project. */
export interface Client {
  node: InfraNode | null;
  host: Host | null;
  /** What firewalls see when the client connects to a public address. */
  origin: Origin;
}

interface HopOptions {
  fix?: string;
  docsUrl?: string;
  at?: TraceLocation | null;
}

export function addHop(
  run: Run,
  layer: HopLayer,
  status: HopStatus,
  title: string,
  detail: string,
  options: HopOptions = {},
): void {
  run.hops.push({
    layer,
    status,
    title,
    detail,
    fix: options.fix ?? null,
    docsUrl: options.docsUrl ?? null,
    at: options.at ?? null,
  });
}

export function symptom(run: Run, kind: SymptomKind, ip: string = run.target.host): string {
  if (run.upstream) return run.albTarget && kind === 'timeout' ? GATEWAY_TIMEOUT : BAD_GATEWAY;
  return symptomText(run.style, kind, { host: run.target.host, ip, port: run.target.port });
}

/** Records the failing hop and ends the trace. */
export function block(
  run: Run,
  layer: HopLayer,
  title: string,
  detail: string,
  failure: HopOptions & { symptom: string },
): TraceOutcome {
  addHop(run, layer, 'fail', title, detail, failure);
  return { kind: 'blocked', symptom: failure.symptom };
}

export const serviceAt = (node: InfraNode): TraceLocation => ({ type: 'service', id: node.id });
export const hostAt = (host: Host): TraceLocation => ({ type: 'host', id: host.id });
