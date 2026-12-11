import { Copy, Trash2 } from 'lucide-react';
import {
  clusterOf,
  validateNodeName,
  type AppNode,
  type DatabaseNode,
  type InfraNode,
  type ProxyNode,
} from '../../engine';
import { labStore, useLab } from '../../store';
import { CommitInput, CopyableValue, Field, NumberInput, Select, Toggle } from '../fields';
import { ORIGIN_TLS_OPTIONS, tunnelAddress } from './cloudLogic';

function updateApp(node: AppNode, recipe: (draft: AppNode) => void): void {
  labStore.getState().updateNode(node.id, (draft) => {
    if (draft.kind === 'app') recipe(draft);
  });
}

function updateDatabase(node: DatabaseNode, recipe: (draft: DatabaseNode) => void): void {
  labStore.getState().updateNode(node.id, (draft) => {
    if (draft.kind === 'database') recipe(draft);
  });
}

function ReadOnlyValue({ label, value }: { label: string; value: string }) {
  return (
    <Field label={label}>
      <div className="rounded-md border border-white/10 bg-white/5 px-2.5 py-1.5 text-sm text-white/60">
        {value}
      </div>
    </Field>
  );
}

function AppSettings({ node }: { node: AppNode }) {
  const { source } = node;
  const onCluster = useLab((s) => s.project !== null && clusterOf(s.project.graph, node) !== null);
  return (
    <>
      <Field label="Source">
        <Select
          label="Source type"
          value={source.type}
          options={[
            { value: 'image', label: 'Docker image' },
            { value: 'repo', label: 'Git repository' },
          ]}
          onChange={(type) => {
            updateApp(node, (draft) => {
              draft.source =
                type === 'image'
                  ? { type: 'image', image: 'node:22-alpine' }
                  : { type: 'repo', repo: '', dockerfile: 'Dockerfile' };
            });
          }}
        />
      </Field>
      {source.type === 'image' ? (
        <Field label="Image">
          <CommitInput
            label="Image"
            mono
            value={source.image}
            onCommit={(image) => {
              updateApp(node, (draft) => {
                draft.source = { type: 'image', image };
              });
              return null;
            }}
          />
        </Field>
      ) : (
        <>
          <Field label="Repository">
            <CommitInput
              label="Repository"
              mono
              value={source.repo}
              placeholder="github.com/user/repo"
              onCommit={(repo) => {
                updateApp(node, (draft) => {
                  draft.source = { type: 'repo', repo, dockerfile: source.dockerfile };
                });
                return null;
              }}
            />
          </Field>
          <Field label="Dockerfile">
            <CommitInput
              label="Dockerfile"
              mono
              value={source.dockerfile}
              onCommit={(dockerfile) => {
                updateApp(node, (draft) => {
                  draft.source = { type: 'repo', repo: source.repo, dockerfile };
                });
                return null;
              }}
            />
          </Field>
        </>
      )}
      <Field label="Start command">
        <CommitInput
          label="Start command"
          mono
          value={node.startCommand ?? ''}
          placeholder="Use the image default"
          onCommit={(command) => {
            updateApp(node, (draft) => {
              draft.startCommand = command.trim() === '' ? null : command;
            });
            return null;
          }}
        />
      </Field>
      <Field label="Replicas" help={onCluster ? 'k8sPod' : 'replicas'}>
        <NumberInput
          label="Replicas"
          value={node.replicas}
          min={1}
          max={50}
          onCommit={(replicas) => {
            updateApp(node, (draft) => {
              draft.replicas = replicas;
            });
          }}
        />
      </Field>
      <Field label="Healthcheck" help={onCluster ? 'k8sProbes' : 'healthcheck'}>
        <Toggle
          label="Enabled"
          checked={node.healthcheck !== null}
          onChange={(on) => {
            updateApp(node, (draft) => {
              draft.healthcheck = on ? { path: '/', intervalSec: 30 } : null;
            });
          }}
        />
      </Field>
      {node.healthcheck && (
        <div className="grid grid-cols-2 gap-3">
          <Field label="Path">
            <CommitInput
              label="Healthcheck path"
              mono
              value={node.healthcheck.path}
              onCommit={(path) => {
                if (!path.startsWith('/')) return 'The path must start with /.';
                updateApp(node, (draft) => {
                  if (draft.healthcheck) draft.healthcheck.path = path;
                });
                return null;
              }}
            />
          </Field>
          <Field label="Interval (s)">
            <NumberInput
              label="Healthcheck interval"
              value={node.healthcheck.intervalSec}
              min={1}
              max={3600}
              onCommit={(intervalSec) => {
                updateApp(node, (draft) => {
                  if (draft.healthcheck) draft.healthcheck.intervalSec = intervalSec;
                });
              }}
            />
          </Field>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="CPU (vCPU)">
          <NumberInput
            label="CPU"
            integer={false}
            value={node.resources.cpu}
            min={0.1}
            max={32}
            onCommit={(cpu) => {
              updateApp(node, (draft) => {
                draft.resources.cpu = cpu;
              });
            }}
          />
        </Field>
        <Field label="Memory (MB)">
          <NumberInput
            label="Memory"
            value={node.resources.memoryMb}
            min={64}
            max={131072}
            onCommit={(memoryMb) => {
              updateApp(node, (draft) => {
                draft.resources.memoryMb = memoryMb;
              });
            }}
          />
        </Field>
      </div>
    </>
  );
}

function DatabaseSettings({ node }: { node: DatabaseNode }) {
  return (
    <>
      <ReadOnlyValue label="Engine" value={node.engine} />
      <Field label="Version">
        <CommitInput
          label="Version"
          mono
          value={node.version}
          onCommit={(version) => {
            if (version.trim() === '') return 'Version cannot be empty.';
            updateDatabase(node, (draft) => {
              draft.version = version.trim();
            });
            return null;
          }}
        />
      </Field>
      <Field label="Volume" help="volume">
        <Toggle
          label="Persist data on a volume"
          checked={node.volume !== null}
          onChange={(on) => {
            updateDatabase(node, (draft) => {
              draft.volume = on ? { sizeGb: 10 } : null;
            });
          }}
        />
      </Field>
      {node.volume ? (
        <Field label="Size (GB)">
          <NumberInput
            label="Volume size"
            value={node.volume.sizeGb}
            min={1}
            max={10000}
            onCommit={(sizeGb) => {
              updateDatabase(node, (draft) => {
                draft.volume = { sizeGb };
              });
            }}
          />
        </Field>
      ) : (
        <p className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-200">
          Without a volume the data is lost every time this database restarts or redeploys.
        </p>
      )}
    </>
  );
}

function ProxySettings({ node }: { node: ProxyNode }) {
  if (node.engine === 'cloudflared') {
    return (
      <>
        <ReadOnlyValue label="Engine" value="cloudflared (Cloudflare Tunnel)" />
        <Field label="Tunnel address" help="cloudflareTunnel">
          <CopyableValue value={tunnelAddress(node.id)} label="tunnel address" />
          <p className="text-xs text-white/45">
            Point a proxied CNAME record at this name. The connector dials out to Cloudflare, so it
            needs no inbound port.
          </p>
        </Field>
      </>
    );
  }
  const explanation =
    node.engine === 'ingress'
      ? 'cert-manager obtains and renews the certificate. The generated manifests assume a ClusterIssuer named "letsencrypt" and annotate the Ingress with it; "Off" serves plain http only.'
      : ORIGIN_TLS_OPTIONS.find((option) => option.value === node.tls)?.explanation;
  return (
    <>
      <ReadOnlyValue label="Engine" value={node.engine} />
      <Field label="TLS" help="cloudflareSsl">
        <Select
          label="TLS"
          value={node.tls}
          options={ORIGIN_TLS_OPTIONS}
          onChange={(tls) => {
            labStore.getState().updateNode(node.id, (draft) => {
              if (draft.kind === 'proxy') draft.tls = tls;
            });
          }}
        />
        {explanation && <p className="text-xs text-white/45">{explanation}</p>}
      </Field>
    </>
  );
}

export function SettingsTab({ node }: { node: InfraNode }) {
  const graph = useLab((s) => s.project?.graph);
  return (
    <div className="space-y-4">
      <Field label="Name">
        <CommitInput
          label="Name"
          mono
          value={node.name}
          onCommit={(name) => {
            if (!graph) return null;
            const error = validateNodeName(name, graph, node.environmentId, node.id);
            if (error !== null) return error;
            labStore.getState().renameNode(node.id, name);
            return null;
          }}
        />
      </Field>
      {node.kind === 'app' && <AppSettings node={node} />}
      {node.kind === 'database' && <DatabaseSettings node={node} />}
      {node.kind === 'proxy' && <ProxySettings node={node} />}
      <button
        type="button"
        className="flex w-full items-center justify-center gap-2 rounded-md border border-white/10 px-3 py-2 text-sm text-white/80 hover:bg-white/5"
        onClick={() => {
          labStore.getState().duplicateNode(node.id);
        }}
      >
        <Copy className="size-4" />
        Duplicate service
      </button>
      <button
        type="button"
        className="flex w-full items-center justify-center gap-2 rounded-md border border-red-500/30 px-3 py-2 text-sm text-red-300 hover:bg-red-500/10"
        onClick={() => {
          labStore.getState().removeNode(node.id);
        }}
      >
        <Trash2 className="size-4" />
        Delete service
      </button>
    </div>
  );
}
