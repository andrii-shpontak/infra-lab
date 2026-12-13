import type { DatabaseEngine, Host, InfraGraph, InfraNode, ProxyEngine } from '../model/types';
import { hasBackupSidecar, OFFSITE_STAGING_MINS } from '../generators/compose';
import { replicasOf, startedNodes } from './memory';

/**
 * The model is a snapshot taken this many days after the servers started: long enough for an
 * unrotated log to show what it does, short enough that a healthy disk is still healthy.
 */
export const UPTIME_DAYS = 90;

export const ALMOST_FULL_PERCENT = 85;

export const SYSTEM_GB = 5;

export const APP_IMAGE_GB = 0.4;

export const DATABASE_IMAGE_GB: Record<DatabaseEngine, number> = {
  postgres: 0.45,
  mysql: 0.6,
  redis: 0.05,
  mongo: 0.7,
};

export const PROXY_IMAGE_GB: Record<ProxyEngine, number> = {
  caddy: 0.05,
  nginx: 0.07,
  traefik: 0.15,
  cloudflared: 0.06,
  ingress: 0,
};

/** Without a volume the data lives in the container's writable layer. */
export const LAYER_DATA_GB = 1;

/** Databases and proxies log to json-file without rotation, but a quiet 5 MB a day. */
export const QUIET_LOG_MB_PER_DAY = 5;

/** A dump is roughly a fifth of the data it was taken from, compressed. */
export const DUMP_SHARE = 0.2;

export const DISK_DOCS = 'https://docs.docker.com/engine/logging/drivers/json-file/';

export type DiskCategory = 'system' | 'images' | 'volumes' | 'logs' | 'backups';

export interface DiskItem {
  label: string;
  gb: number;
  category: DiskCategory;
}

export interface HostDisk {
  sizeGb: number;
  usedGb: number;
  breakdown: DiskItem[];
  percent: number;
  full: boolean;
  almostFull: boolean;
}

const MB_PER_GB = 1024;

export function logSizeMb(node: InfraNode): number {
  if (node.kind !== 'app') return QUIET_LOG_MB_PER_DAY * UPTIME_DAYS;
  const unrotated = node.performance.logMbPerDay * UPTIME_DAYS;
  if (node.logging !== null)
    return Math.min(node.logging.maxSizeMb * node.logging.maxFiles, unrotated);
  return unrotated;
}

export function imageGb(node: InfraNode): number {
  switch (node.kind) {
    case 'app':
      return APP_IMAGE_GB;
    case 'database':
      return DATABASE_IMAGE_GB[node.engine];
    case 'proxy':
      return PROXY_IMAGE_GB[node.engine];
  }
}

export const dataGb = (node: InfraNode): number =>
  node.kind === 'database' ? (node.volume?.sizeGb ?? LAYER_DATA_GB) : 0;

export function dumpCount(node: InfraNode): number {
  if (node.kind !== 'database' || node.backup === null) return 0;
  const hourly = node.backup.schedule === 'hourly';
  // Staging keeps the last hours in last/ and the newest dump of today and yesterday in daily/.
  if (node.backup.destination === 'object-storage')
    return hourly ? OFFSITE_STAGING_MINS / 60 + 2 : 2;
  return node.backup.retentionDays * (hourly ? 24 : 1);
}

/** The dumps of the generated sidecar share the server's disk, apart from what has been uploaded off-site. */
export function localBackupGb(node: InfraNode): number {
  if (!hasBackupSidecar(node)) return 0;
  return dataGb(node) * DUMP_SHARE * dumpCount(node);
}

function label(graph: InfraGraph, node: InfraNode, text: string): string {
  return graph.environments.length > 1
    ? `${text} (${graph.environments.find((e) => e.id === node.environmentId)?.name ?? ''})`
    : text;
}

/** Everything one server's disk holds, itemised so the audit and the terminal can name the biggest part. */
export function hostDisk(graph: InfraGraph, host: Host): HostDisk {
  const sizeGb = host.diskGb;
  const breakdown: DiskItem[] = [];
  if (host.kind === 'server') {
    breakdown.push({ label: 'Operating system', gb: SYSTEM_GB, category: 'system' });
    for (const node of startedNodes(graph, host)) {
      breakdown.push({
        label: label(graph, node, `Image ${node.name}`),
        gb: imageGb(node),
        category: 'images',
      });
      if (node.kind === 'database') {
        breakdown.push({
          label: label(graph, node, `${node.name} data`),
          gb: dataGb(node),
          category: 'volumes',
        });
        const backups = localBackupGb(node);
        if (backups > 0) {
          breakdown.push({
            label: label(graph, node, `${node.name} backups`),
            gb: backups,
            category: 'backups',
          });
        }
      }
      const replicas = replicasOf(node);
      breakdown.push({
        label: label(graph, node, `${node.name} logs`),
        gb: (logSizeMb(node) * replicas) / MB_PER_GB,
        category: 'logs',
      });
    }
  }
  const usedGb = breakdown.reduce((sum, item) => sum + item.gb, 0);
  const percent = sizeGb > 0 ? (usedGb / sizeGb) * 100 : 0;
  return {
    sizeGb,
    usedGb,
    breakdown,
    percent,
    full: host.kind === 'server' && usedGb >= sizeGb,
    almostFull: host.kind === 'server' && percent >= ALMOST_FULL_PERCENT,
  };
}
