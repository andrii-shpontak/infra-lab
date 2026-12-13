import type { ReactNode } from 'react';
import {
  backupDrill,
  clusterOf,
  type AppNode,
  type DatabaseBackup,
  type DatabaseNode,
  type DeployStrategy,
  type InfraNode,
  type MigrationStyle,
} from '../../engine';
import { labStore, useLab } from '../../store';
import { Field, NumberInput, Select, Toggle } from '../fields';
import { HPA_TEXT, hpaReadiness } from './k8sLogic';

const STRATEGIES: readonly { value: DeployStrategy; label: string }[] = [
  { value: 'recreate', label: 'Recreate' },
  { value: 'rolling', label: 'Rolling' },
  { value: 'blue-green', label: 'Blue-green' },
  { value: 'canary', label: 'Canary' },
];

const MIGRATIONS: readonly { value: MigrationStyle; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'breaking', label: 'Breaking' },
  { value: 'expand-contract', label: 'Expand-contract' },
];

const BACKUP_SCHEDULES: readonly { value: DatabaseBackup['schedule']; label: string }[] = [
  { value: 'hourly', label: 'Hourly' },
  { value: 'daily', label: 'Daily' },
];

const BACKUP_DESTINATIONS: readonly { value: DatabaseBackup['destination']; label: string }[] = [
  { value: 'named-volume', label: 'Named volume' },
  { value: 'host-directory', label: 'Host directory' },
  { value: 'object-storage', label: 'Object storage (S3)' },
];

const MAX_INSTANCES = 50;

function updateApp(node: AppNode, recipe: (draft: AppNode) => void): void {
  labStore.getState().updateNode(node.id, (draft) => {
    if (draft.kind === 'app') recipe(draft);
  });
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-3 border-t border-white/10 pt-4">
      <div className="text-xs font-semibold uppercase tracking-wide text-white/50">{title}</div>
      {children}
    </div>
  );
}

function AppRuntime({ node }: { node: AppNode }) {
  const { performance, autoscaling, release } = node;
  const cluster = useLab((s) => (s.project ? clusterOf(s.project.graph, node) : null));
  const hpa = cluster === null ? null : hpaReadiness(cluster, node);
  return (
    <>
      <Section title="Performance">
        <div className="grid grid-cols-2 gap-3">
          <Field label="CPU ms per request">
            <NumberInput
              label="CPU ms per request"
              integer={false}
              value={performance.cpuMsPerRequest}
              min={0.1}
              max={10000}
              onCommit={(cpuMsPerRequest) => {
                updateApp(node, (draft) => {
                  draft.performance.cpuMsPerRequest = cpuMsPerRequest;
                });
              }}
            />
          </Field>
          <Field label="DB queries per request">
            <NumberInput
              label="DB queries per request"
              integer={false}
              value={performance.dbQueriesPerRequest}
              min={0.1}
              max={1000}
              onCommit={(dbQueriesPerRequest) => {
                updateApp(node, (draft) => {
                  draft.performance.dbQueriesPerRequest = dbQueriesPerRequest;
                });
              }}
            />
          </Field>
        </div>
        <Field label="DB pool size" help="connectionPool">
          <NumberInput
            label="DB pool size"
            value={performance.dbPoolSize}
            min={1}
            max={1000}
            onCommit={(dbPoolSize) => {
              updateApp(node, (draft) => {
                draft.performance.dbPoolSize = dbPoolSize;
              });
            }}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Peak memory (MB)">
            <NumberInput
              label="Peak memory (MB)"
              value={performance.peakMemoryMb}
              min={1}
              max={1048576}
              onCommit={(peakMemoryMb) => {
                updateApp(node, (draft) => {
                  draft.performance.peakMemoryMb = peakMemoryMb;
                });
              }}
            />
          </Field>
          <Field label="Logs per day (MB)">
            <NumberInput
              label="Logs per day (MB)"
              integer={false}
              value={performance.logMbPerDay}
              min={0}
              max={1048576}
              onCommit={(logMbPerDay) => {
                updateApp(node, (draft) => {
                  draft.performance.logMbPerDay = logMbPerDay;
                });
              }}
            />
          </Field>
        </div>
        {cluster === null ? (
          <>
            <Field label="Log rotation">
              <Toggle
                label="json-file max-size and max-file"
                checked={node.logging !== null}
                onChange={(on) => {
                  updateApp(node, (draft) => {
                    draft.logging = on ? { maxSizeMb: 10, maxFiles: 3 } : null;
                  });
                }}
              />
            </Field>
            {node.logging && (
              <div className="grid grid-cols-2 gap-3">
                <Field label="max-size (MB)">
                  <NumberInput
                    label="max-size (MB)"
                    value={node.logging.maxSizeMb}
                    min={1}
                    max={10240}
                    onCommit={(maxSizeMb) => {
                      updateApp(node, (draft) => {
                        if (draft.logging) draft.logging.maxSizeMb = maxSizeMb;
                      });
                    }}
                  />
                </Field>
                <Field label="max-file">
                  <NumberInput
                    label="max-file"
                    value={node.logging.maxFiles}
                    min={1}
                    max={100}
                    onCommit={(maxFiles) => {
                      updateApp(node, (draft) => {
                        if (draft.logging) draft.logging.maxFiles = maxFiles;
                      });
                    }}
                  />
                </Field>
              </div>
            )}
          </>
        ) : (
          <p className="text-xs text-white/60">The kubelet rotates container logs.</p>
        )}
      </Section>
      <Section title="Autoscaling">
        <Field label="Autoscaling" help={cluster === null ? 'autoscaling' : 'k8sHpa'}>
          <Toggle
            label="Enabled"
            checked={autoscaling !== null}
            onChange={(on) => {
              updateApp(node, (draft) => {
                draft.autoscaling = on
                  ? {
                      min: draft.replicas,
                      max: Math.min(MAX_INSTANCES, Math.max(draft.replicas * 2, 4)),
                      targetCpuPercent: 70,
                    }
                  : null;
              });
            }}
          />
        </Field>
        {autoscaling && (
          <div className="grid grid-cols-3 gap-3">
            <Field label="Min">
              <NumberInput
                label="Min"
                value={autoscaling.min}
                min={1}
                max={autoscaling.max}
                onCommit={(min) => {
                  updateApp(node, (draft) => {
                    if (draft.autoscaling) draft.autoscaling.min = min;
                  });
                }}
              />
            </Field>
            <Field label="Max">
              <NumberInput
                label="Max"
                value={autoscaling.max}
                min={autoscaling.min}
                max={MAX_INSTANCES}
                onCommit={(max) => {
                  updateApp(node, (draft) => {
                    if (draft.autoscaling) draft.autoscaling.max = max;
                  });
                }}
              />
            </Field>
            <Field label="Target CPU %">
              <NumberInput
                label="Target CPU %"
                integer={false}
                value={autoscaling.targetCpuPercent}
                min={10}
                max={95}
                onCommit={(targetCpuPercent) => {
                  updateApp(node, (draft) => {
                    if (draft.autoscaling) draft.autoscaling.targetCpuPercent = targetCpuPercent;
                  });
                }}
              />
            </Field>
          </div>
        )}
        {hpa === null ? (
          <p className="text-xs text-white/45">Simulated: compose doesn&apos;t autoscale</p>
        ) : (
          autoscaling && (
            <p className={`text-xs ${hpa === 'active' ? 'text-emerald-300' : 'text-amber-300'}`}>
              {HPA_TEXT[hpa]}
            </p>
          )
        )}
      </Section>
      <Section title="Release">
        <Field label="Strategy" help="deployStrategies">
          <Select
            label="Strategy"
            value={release.strategy}
            options={STRATEGIES}
            onChange={(strategy) => {
              updateApp(node, (draft) => {
                draft.release.strategy = strategy;
              });
            }}
          />
        </Field>
        <Field label="Migration" help="migrations">
          <Select
            label="Migration"
            value={release.migration}
            options={MIGRATIONS}
            onChange={(migration) => {
              updateApp(node, (draft) => {
                draft.release.migration = migration;
              });
            }}
          />
        </Field>
      </Section>
    </>
  );
}

function BackupsSection({
  node,
  edit,
}: {
  node: DatabaseNode;
  edit: (recipe: (draft: DatabaseNode) => void) => void;
}) {
  const graph = useLab((s) => s.project?.graph ?? null);
  const backup = node.backup;
  const drill = graph === null ? null : backupDrill(graph, node);
  const managed =
    graph?.hosts.find((host) => host.id === node.placement?.hostId)?.kind === 'managed-database';
  if (managed) {
    return (
      <Section title="Backups">
        <p className="text-xs text-white/60">RDS keeps its own automated snapshots.</p>
      </Section>
    );
  }
  return (
    <Section title="Backups">
      <Field label="Backups">
        <Toggle
          label="Dump on a schedule"
          checked={backup !== null}
          onChange={(on) => {
            edit((draft) => {
              draft.backup = on
                ? { schedule: 'daily', destination: 'named-volume', retentionDays: 7 }
                : null;
            });
          }}
        />
      </Field>
      {backup && node.engine !== 'postgres' && (
        <p className="text-xs text-white/60">
          The generator writes a dump command into the README instead of a backup sidecar.
        </p>
      )}
      {backup && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Schedule">
              <Select
                label="Backup schedule"
                value={backup.schedule}
                options={BACKUP_SCHEDULES}
                onChange={(schedule) => {
                  edit((draft) => {
                    if (draft.backup) draft.backup.schedule = schedule;
                  });
                }}
              />
            </Field>
            <Field label="Retention (days)">
              <NumberInput
                label="Backup retention (days)"
                value={backup.retentionDays}
                min={1}
                max={365}
                onCommit={(retentionDays) => {
                  edit((draft) => {
                    if (draft.backup) draft.backup.retentionDays = retentionDays;
                  });
                }}
              />
            </Field>
          </div>
          <Field label="Destination">
            <Select
              label="Backup destination"
              value={backup.destination}
              options={BACKUP_DESTINATIONS}
              onChange={(destination) => {
                edit((draft) => {
                  if (draft.backup) draft.backup.destination = destination;
                });
              }}
            />
          </Field>
        </>
      )}
      {drill && (
        <>
          <table className="w-full text-xs">
            <tbody>
              {drill.scenarios.map((scenario) => (
                <tr key={scenario.id} className="border-t border-white/5 align-top">
                  <td
                    className={`py-1.5 pr-2 font-semibold ${scenario.survives ? 'text-emerald-300' : 'text-red-300'}`}
                    aria-label={scenario.survives ? 'survives' : 'lost'}
                  >
                    {scenario.survives ? '✓' : '✗'}
                  </td>
                  <td className="py-1.5 pr-2 text-white/80">{scenario.label}</td>
                  <td className="py-1.5 text-white/50">
                    {scenario.explanation}{' '}
                    <a
                      href={scenario.docsUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-sky-300 underline"
                    >
                      Docs
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-xs text-white/70">
            {drill.maxDataLossHours === null
              ? 'Without a backup, all data is lost.'
              : `You can lose up to ${String(drill.maxDataLossHours)} ${drill.maxDataLossHours === 1 ? 'hour' : 'hours'} of data`}
          </p>
        </>
      )}
    </Section>
  );
}

function DatabaseRuntime({ node }: { node: DatabaseNode }) {
  const edit = (recipe: (draft: DatabaseNode) => void): void => {
    labStore.getState().updateNode(node.id, (draft) => {
      if (draft.kind === 'database') recipe(draft);
    });
  };
  return (
    <>
      <Section title="Performance">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Query time (ms)">
            <NumberInput
              label="Query time (ms)"
              integer={false}
              value={node.performance.queryMs}
              min={0.1}
              max={10000}
              onCommit={(queryMs) => {
                edit((draft) => {
                  draft.performance.queryMs = queryMs;
                });
              }}
            />
          </Field>
          <Field label="Max connections" help="connectionPool">
            <NumberInput
              label="Max connections"
              value={node.performance.maxConnections}
              min={1}
              max={100000}
              onCommit={(maxConnections) => {
                edit((draft) => {
                  draft.performance.maxConnections = maxConnections;
                });
              }}
            />
          </Field>
        </div>
      </Section>
      <BackupsSection node={node} edit={edit} />
    </>
  );
}

export function RuntimeSections({ node }: { node: InfraNode }) {
  if (node.kind === 'app') return <AppRuntime node={node} />;
  if (node.kind === 'database') return <DatabaseRuntime node={node} />;
  return null;
}
