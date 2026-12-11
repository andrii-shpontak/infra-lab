import type { HostId, InfraGraph } from '../../model/types';
import type { TraceLocation } from '../../reachability/types';
import type { GeneratorNote } from '../types';

export type TfProvider = 'hcloud' | 'digitalocean' | 'aws' | 'cloudflare' | 'hetznerdns';

export interface TfVariable {
  name: string;
  description: string;
  sensitive: boolean;
  /** HCL type expression; plain strings when omitted. */
  type?: string;
}

export interface TfOutput {
  name: string;
  value: string;
  description: string;
  at: TraceLocation;
}

/** What the provider files hand to each other and to versions.tf, variables.tf, outputs.tf and dns.tf. */
export interface TfContext {
  graph: InfraGraph;
  notes: GeneratorNote[];
  providers: Set<TfProvider>;
  variables: Map<string, TfVariable>;
  outputs: TfOutput[];
  /**
   * Model value (a server's public IP, an ALB or RDS endpoint) to the Terraform expression that
   * produces the real one, so DNS records follow the resource instead of a documentation address.
   */
  valueRefs: Map<string, string>;
}

export function addVariable(ctx: TfContext, variable: TfVariable): void {
  ctx.variables.set(variable.name, variable);
}

export const hostAt = (id: HostId): TraceLocation => ({ type: 'host', id });
