import type { EnvironmentId, HostId, InfraGraph, NodeId } from '../model/types';
import type { TraceLocation } from '../reachability/types';

export type FileLanguage =
  'yaml' | 'caddyfile' | 'nginx' | 'shell' | 'terraform' | 'dotenv' | 'markdown';

/** 1-based, inclusive line range that configures `at`; the Config view highlights it. */
export interface LineSpan {
  at: TraceLocation;
  from: number;
  to: number;
}

export interface GeneratedFile {
  /** POSIX path inside the export, e.g. `servers/app-1/production/docker-compose.yml`. */
  path: string;
  language: FileLanguage;
  content: string;
  spans: LineSpan[];
  /** The server this file is meant for; `null` for project-wide files. */
  hostId: HostId | null;
  environmentId: EnvironmentId | null;
}

export interface GeneratorNote {
  message: string;
  at: TraceLocation | null;
}

export interface GeneratorOutput {
  /** Sorted by `path`; deterministic for the same project. */
  files: GeneratedFile[];
  notes: GeneratorNote[];
}

export interface ComposeImportOptions {
  /** `null` imports a design only: services stay undeployed. */
  hostId: HostId | null;
}

export interface ComposeImportResult {
  /** Ids of the services created in the graph. */
  nodeIds: NodeId[];
  /** Everything the import skipped or guessed, phrased for the user. */
  notes: string[];
}

export type ProxyImportEngine = 'caddy' | 'nginx';

export interface ProxyImportOptions {
  engine: ProxyImportEngine;
  /** `null` imports a design only: the proxy and any stand-in apps stay undeployed. */
  hostId: HostId | null;
  environmentId: EnvironmentId;
}

export interface ProxyImportResult {
  /** The graph that was passed in, now holding the new nodes. */
  graph: InfraGraph;
  /** The proxy first, then the stand-in apps created for upstreams that match no service. */
  nodeIds: NodeId[];
  notes: string[];
}
