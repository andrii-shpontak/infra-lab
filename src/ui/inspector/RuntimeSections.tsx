import type { ReactNode } from 'react';
import {
  clusterOf,
  type AppNode,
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

function DatabaseRuntime({ node }: { node: DatabaseNode }) {
  const edit = (recipe: (draft: DatabaseNode) => void): void => {
    labStore.getState().updateNode(node.id, (draft) => {
      if (draft.kind === 'database') recipe(draft);
    });
  };
  return (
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
  );
}

export function RuntimeSections({ node }: { node: InfraNode }) {
  if (node.kind === 'app') return <AppRuntime node={node} />;
  if (node.kind === 'database') return <DatabaseRuntime node={node} />;
  return null;
}
