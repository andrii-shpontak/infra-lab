export type { Random } from './random';
export * from './model/types';
export {
  NODE_NAME_PATTERN,
  VARIABLE_KEY_PATTERN,
  RESERVED_VARIABLE_KEYS,
  validateNodeName,
  validateVariableKey,
  uniqueName,
} from './model/names';
export { labProjectSchema, parseProject } from './model/schema';
export { migrateProject, type MigrationResult } from './model/migrations';
export { builtinVariables } from './variables/builtins';
export { parseReferences, type VariableRef } from './variables/references';
export {
  resolveNodeVariables,
  type ResolveProblem,
  type ResolvedVariable,
} from './variables/resolve';
export { deriveEdges, type DependencyEdge } from './graph/edges';
export {
  CONNECTION_VARIABLE,
  createNode,
  createEmptyProject,
  createHost,
  createPrivateNetwork,
  createDnsZone,
  createDockerNetwork,
  createManagedDatabase,
  createLoadBalancer,
  createAlbListener,
  createKubernetesCluster,
  createNetworkPolicy,
  createNetworkPolicyRule,
  type NewNodeSpec,
} from './graph/factories';
export {
  addNode,
  duplicateNode,
  removeNode,
  renameNode,
  connect,
  disconnect,
  type OperationResult,
} from './graph/operations';
export {
  addHost,
  removeHost,
  renameHost,
  addNetwork,
  removeNetwork,
  renameNetwork,
  attachHost,
  detachHost,
  setInterfaceSubnet,
  placeService,
  unplaceService,
  removeDockerNetwork,
} from './graph/topology';
export {
  publishConflicts,
  publishAddressProblem,
  validateFirewallRule,
  validateInterfaceIp,
  validateDnsRecord,
  validateHostName,
  type PublishConflict,
} from './graph/validation';
export {
  containerAddresses,
  resolveDnsName,
  fqdnOf,
  hostByPublicIp,
  hostByEndpoint,
  subnetPlacements,
  type DnsStep,
  type DnsResolution,
} from './graph/derived';
export {
  parseIpv4,
  formatIpv4,
  parseCidr,
  cidrContains,
  cidrsOverlap,
  rangesCover,
  isPrivateIpv4,
  nextFreeIp,
  type Cidr,
} from './net/ipv4';
export {
  isCluster,
  kubernetesAddresses,
  clusterOf,
  isDefaultDeny,
  servicesOn,
  NODE_PORT_MIN,
  NODE_PORT_MAX,
  type Cluster,
  type ClusterNode,
} from './graph/kubernetes';
export { isHostname } from './net/hostname';
export { securityGroupSource, securityGroupHost } from './net/securityGroup';
export { HOST_PROVIDERS, DNS_PROVIDERS, type HostProviderInfo } from './providers';
export {
  CLOUDFLARE_IPV4_RANGES,
  CLOUDFLARE_HTTP_PORTS,
  CLOUDFLARE_HTTPS_PORTS,
  cloudflareFirewallRules,
} from './net/cloudflare';
export * from './reachability/types';
export { parseTarget } from './reachability/target';
export { trace } from './reachability/trace';
export { suggestTargets, connectionRequest, variableTargets } from './reachability/suggest';
export { reachabilityMatrix } from './reachability/matrix';
export {
  nodesIn,
  findNodeByName,
  environmentOf,
  nodeLabel,
  validateEnvironmentName,
} from './environments/helpers';
export { addEnvironment, renameEnvironment, removeEnvironment } from './environments/environments';
export { diffEnvironments } from './environments/diff';
export { promoteChanges } from './environments/promote';
export * from './environments/types';
export * from './resources';
export * from './audit/types';
export { AUDIT_RULES } from './audit/rules';
export { runAudit } from './audit/run';
export { generateProject, importCompose, importProxyConfig } from './generators';
export * from './generators/diff';
export * from './generators/types';
export * from './missions/types';
export { evaluateMission } from './missions/evaluate';
export {
  findService,
  hostOf,
  publicIpOf,
  withPublicIp,
  reaches,
  reachesServer,
  blocked,
  blockedByFirewall,
  auditClean,
  dependencyWorks,
  routedPrivately,
  servedThroughCloudflare,
  servedThroughTunnel,
  servedThroughLoadBalancer,
  cloudflareSetting,
  reachesInternet,
  type ServiceRef,
} from './missions/checks';
export * from './simulation/types';
export { createSimulation, stepSimulation, runScenario } from './simulation';
export {
  encodeShareHash,
  decodeShareHash,
  isShareHash,
  stripSecrets,
  MAX_LINK_PAYLOAD,
} from './share/link';
export { runCommand } from './terminal/run';
export type { TerminalContext, TerminalResult, TerminalVantage } from './terminal/types';
export * from './cost/estimate';
export { EUR_TO_USD, PRICES_CHECKED_AT, PRICING_PAGES } from './cost/prices';
