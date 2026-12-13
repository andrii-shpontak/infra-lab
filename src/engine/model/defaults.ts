import type {
  AppPerformance,
  CloudflareSettings,
  DatabaseEngine,
  DatabasePerformance,
  LoadBalancing,
  OriginTls,
  KubernetesCluster,
  KubernetesPlacement,
  ProxyEngine,
  ReleasePlan,
} from './types';

export const DEFAULT_APP_PERFORMANCE: AppPerformance = {
  cpuMsPerRequest: 20,
  dbQueriesPerRequest: 2,
  dbPoolSize: 10,
  peakMemoryMb: 256,
  logMbPerDay: 20,
};

export const DEFAULT_DISK_GB = 40;

export const DEFAULT_RELEASE: ReleasePlan = { strategy: 'recreate', migration: 'none' };

export const DEFAULT_LOAD_BALANCING: LoadBalancing = {
  policy: 'round-robin',
  healthChecks: 'none',
};

/** Typical per-query time and the engines' documented default connection limits. */
export const DEFAULT_DATABASE_PERFORMANCE: Record<DatabaseEngine, DatabasePerformance> = {
  postgres: { queryMs: 5, maxConnections: 100 },
  mysql: { queryMs: 5, maxConnections: 151 },
  redis: { queryMs: 0.3, maxConnections: 10000 },
  mongo: { queryMs: 5, maxConnections: 1000 },
};

/** Cloudflare has defaulted new zones to Full since 2022. */
export function defaultCloudflareSettings(): CloudflareSettings {
  return { sslMode: 'full', alwaysUseHttps: false, wafRules: [], cacheRules: [] };
}

/** Caddy and Traefik obtain their own certificates; nginx and cloudflared serve no TLS until configured. */
export const DEFAULT_ORIGIN_TLS: Record<ProxyEngine, OriginTls> = {
  caddy: 'auto',
  traefik: 'auto',
  nginx: 'off',
  cloudflared: 'off',
  /** Assumes cert-manager with a Let's Encrypt issuer, the usual way an Ingress gets a certificate. */
  ingress: 'auto',
};

export const DEFAULT_KUBERNETES_PLACEMENT: KubernetesPlacement = {
  serviceType: 'ClusterIP',
  nodePort: null,
};

/** A fresh cluster: a CNI that enforces NetworkPolicy, one pool of two small nodes, no ingress controller. */
export function defaultKubernetesCluster(poolId: string): KubernetesCluster {
  return {
    distribution: 'k3s',
    version: '1.32',
    cni: 'calico',
    nodePools: [{ id: poolId, name: 'default', count: 2, size: { cpu: 2, memoryMb: 4096 } }],
    ingressController: null,
    metricsServer: false,
    certManager: false,
  };
}
