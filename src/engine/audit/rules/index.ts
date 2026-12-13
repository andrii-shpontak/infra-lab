import type { AuditRule } from '../types';
import { acmeCannotValidate } from './acme-cannot-validate';
import { activeWithoutHealthcheck } from './active-without-healthcheck';
import { brokenReference } from './broken-reference';
import { cloudflareFlexible } from './cloudflare-flexible';
import { cloudflareOriginOpen } from './cloudflare-origin-open';
import { containerOom } from './container-oom';
import { crossEnvironmentConnection } from './cross-environment-connection';
import { crossEnvironmentRoute } from './cross-environment-route';
import { databaseExposed } from './database-exposed';
import { databaseNoBackup } from './database-no-backup';
import { databaseNoVolume } from './database-no-volume';
import { deadPublish } from './dead-publish';
import { diskAlmostFull, diskFull } from './disk-full';
import { dockerBypassesUfw } from './docker-bypasses-ufw';
import { emptySecret } from './empty-secret';
import { environmentsShareNetwork } from './environments-share-network';
import { k8sDbNoPvc } from './k8s-db-no-pvc';
import { k8sHpaNoMetrics, k8sHpaNoRequests } from './k8s-hpa';
import { k8sIngressNoController } from './k8s-ingress-no-controller';
import { k8sNoCertManager } from './k8s-no-cert-manager';
import { k8sNoNetworkPolicy } from './k8s-no-network-policy';
import { k8sPolicyIgnored } from './k8s-policy-ignored';
import { k8sSingleReplicaProd } from './k8s-single-replica-prod';
import { noFirewall } from './no-firewall';
import { noHealthChecksInPool } from './no-health-checks-in-pool';
import { noHealthcheck } from './no-healthcheck';
import { plainSecret } from './plain-secret';
import { poolExceedsDbConnections } from './pool-exceeds-db-connections';
import { portConflict } from './port-conflict';
import { privateSubnetNoEgress } from './private-subnet-no-egress';
import { proxyBypass } from './proxy-bypass';
import { rdsPublic } from './rds-public';
import { routeNotReachable } from './route-not-reachable';
import { sharedSecret } from './shared-secret';
import { sshOpenToWorld } from './ssh-open-to-world';
import { staleDnsRecord } from './stale-dns-record';
import { unreachableDependency } from './unreachable-dependency';

export const AUDIT_RULES: readonly AuditRule[] = [
  unreachableDependency,
  brokenReference,
  databaseExposed,
  deadPublish,
  portConflict,
  sshOpenToWorld,
  dockerBypassesUfw,
  noFirewall,
  proxyBypass,
  staleDnsRecord,
  plainSecret,
  databaseNoVolume,
  noHealthcheck,
  crossEnvironmentConnection,
  crossEnvironmentRoute,
  sharedSecret,
  emptySecret,
  environmentsShareNetwork,
  routeNotReachable,
  acmeCannotValidate,
  noHealthChecksInPool,
  poolExceedsDbConnections,
  activeWithoutHealthcheck,
  cloudflareFlexible,
  cloudflareOriginOpen,
  rdsPublic,
  privateSubnetNoEgress,
  k8sNoNetworkPolicy,
  k8sPolicyIgnored,
  k8sHpaNoRequests,
  k8sHpaNoMetrics,
  k8sIngressNoController,
  k8sNoCertManager,
  k8sDbNoPvc,
  k8sSingleReplicaProd,
  containerOom,
  diskFull,
  diskAlmostFull,
  databaseNoBackup,
];
