import type { EnvironmentId, EnvironmentTier, NodeId, NodeName } from '../model/types';

/** Where the copied services of a new environment run. */
export type ClonePlacement = 'same-servers' | 'new-servers' | 'none';

export interface NewEnvironmentSpec {
  name: NodeName;
  tier: EnvironmentTier;
  /** `null` starts the environment empty. */
  cloneFrom: EnvironmentId | null;
  placement: ClonePlacement;
}

export interface CreatedEnvironment {
  environmentId: EnvironmentId;
  /** Source node id → its copy, so the caller can copy canvas positions. */
  nodeIdMap: Map<NodeId, NodeId>;
}

export type EnvField =
  | 'source'
  | 'startCommand'
  | 'replicas'
  | 'healthcheck'
  | 'resources'
  | 'listen'
  | 'engine'
  | 'version'
  | 'volume'
  | 'routes'
  | 'performance'
  | 'autoscaling'
  | 'release'
  | 'logging'
  | 'backup'
  | 'loadBalancing'
  | 'placement'
  | `variables.${string}`;

export type EnvChangeKind = 'add-node' | 'remove-node' | 'set-field';

/**
 * One difference between two environments, seen as "what promoting the
 * source into the target would change". Services are matched by name.
 */
export interface EnvChange {
  /** Stable across re-diffs of the same graphs: `${nodeName}` or `${nodeName}:${field}`. */
  id: string;
  nodeName: NodeName;
  kind: EnvChangeKind;
  /** `null` for whole-service changes. */
  field: EnvField | null;
  label: string;
  /** Display text; `null` when absent on that side. Secret values are never included. */
  sourceValue: string | null;
  targetValue: string | null;
  secret: boolean;
  promotable: boolean;
  /** Pre-checked in the promote dialog. Always `false` when not promotable. */
  recommended: boolean;
  /** Why it isn't promotable, isn't recommended, or what promoting it won't carry over. */
  note: string | null;
}

export interface EnvDiff {
  sourceId: EnvironmentId;
  targetId: EnvironmentId;
  changes: EnvChange[];
}

export interface PromoteResult {
  applied: number;
  /** Follow-ups the user has to do by hand, e.g. placing a new service or setting a secret. */
  notes: string[];
}
