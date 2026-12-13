import type { Host, InfraGraph } from '../../model/types';
import { ALMOST_FULL_PERCENT, DISK_DOCS, hostDisk } from '../../resources/disk';
import type { AuditFinding, AuditRule } from '../types';

function biggestItem(graph: InfraGraph, host: Host): { text: string; logs: boolean } {
  const disk = hostDisk(graph, host);
  const biggest = [...disk.breakdown].sort((a, b) => b.gb - a.gb)[0];
  if (biggest === undefined) return { text: '', logs: false };
  return {
    text: ` The biggest item is ${biggest.label}: ${biggest.gb.toFixed(1)} GB.`,
    logs: biggest.category === 'logs',
  };
}

function fixFor(host: Host, logs: boolean): string {
  return logs
    ? 'Limit the json-file log of the app: turn on Log rotation in its Deploy tab (max-size and max-file in compose). A bigger disk only postpones the problem.'
    : `Free space on ${host.name} or give it a larger disk (Disk in the server inspector).`;
}

export const diskFull: AuditRule = {
  id: 'disk-full',
  severity: 'error',
  title: 'Server disk is full',
  rationale:
    'A database cannot write when the disk is full, so it crashes and restarts in a loop while the apps in front of it keep running.',
  docsUrl: DISK_DOCS,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const host of graph.hosts) {
      const disk = hostDisk(graph, host);
      if (!disk.full) continue;
      const { text, logs } = biggestItem(graph, host);
      findings.push({
        ruleId: 'disk-full',
        severity: 'error',
        message: `The disk of ${host.name} is full: ${disk.usedGb.toFixed(1)} of ${String(disk.sizeGb)} GB wanted.${text}`,
        fix: fixFor(host, logs),
        docsUrl: DISK_DOCS,
        at: [{ type: 'host', id: host.id }],
        trace: null,
      });
    }
    return findings;
  },
};

export const diskAlmostFull: AuditRule = {
  id: 'disk-almost-full',
  severity: 'warning',
  title: 'Server disk is almost full',
  rationale: `From ${String(ALMOST_FULL_PERCENT)}% the disk has no room for growth: logs, dumps and database files keep getting bigger.`,
  docsUrl: DISK_DOCS,
  check({ graph }) {
    const findings: AuditFinding[] = [];
    for (const host of graph.hosts) {
      const disk = hostDisk(graph, host);
      if (!disk.almostFull || disk.full) continue;
      const { text, logs } = biggestItem(graph, host);
      findings.push({
        ruleId: 'disk-almost-full',
        severity: 'warning',
        message: `The disk of ${host.name} is ${String(Math.round(disk.percent))}% full: ${disk.usedGb.toFixed(1)} of ${String(disk.sizeGb)} GB.${text}`,
        fix: fixFor(host, logs),
        docsUrl: DISK_DOCS,
        at: [{ type: 'host', id: host.id }],
        trace: null,
      });
    }
    return findings;
  },
};
