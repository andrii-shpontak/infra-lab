import { Plus, Trash2 } from 'lucide-react';
import {
  DNS_PROVIDERS,
  fqdnOf,
  hostByPublicIp,
  isHostname,
  resolveDnsName,
  validateDnsRecord,
  type DnsRecord,
  type DnsRecordType,
  type DnsZone,
  type InfraGraph,
} from '../../engine';
import { browserRandom, labStore, useLab } from '../../store';
import { CommitInput, Field, NumberInput, Select, Toggle } from '../fields';
import { CloudflareZoneSettings } from './CloudflareZoneSettings';
import { cnameSuggestions, describeCnameTarget } from './cloudLogic';
import { InspectorShell } from './InspectorShell';

const TYPES: readonly { value: DnsRecordType; label: string }[] = [
  { value: 'A', label: 'A' },
  { value: 'AAAA', label: 'AAAA' },
  { value: 'CNAME', label: 'CNAME' },
  { value: 'TXT', label: 'TXT' },
];

const DEFAULT_IP = '203.0.113.10';

const DEFAULT_VALUES: Record<DnsRecordType, string> = {
  A: DEFAULT_IP,
  AAAA: '2001:db8::1',
  CNAME: 'target.example.net',
  TXT: '',
};

function describeResolution(graph: InfraGraph, zone: DnsZone, record: DnsRecord): string | null {
  if (record.type === 'TXT' || record.type === 'AAAA') return null;
  const inProject = record.type === 'CNAME' ? describeCnameTarget(graph, record.value) : null;
  if (inProject !== null) return inProject;
  const resolution = resolveDnsName(graph, fqdnOf(zone, record));
  const { problem } = resolution;
  if (problem?.kind === 'cname-loop') return `⚠ CNAME loop: ${problem.chain.join(' → ')}`;
  if (problem?.kind === 'external') return `→ ${problem.target} (outside this project)`;
  if (problem?.kind === 'nxdomain') return '⚠ the name does not resolve';
  const ip = resolution.addresses[0];
  if (ip === undefined) return null;
  const host = hostByPublicIp(graph, ip);
  return host ? `→ ${host.name} (${ip})` : `⚠ no server in this project has ${ip}`;
}

function Body({ zone }: { zone: DnsZone }) {
  const graph = useLab((s) => s.project?.graph);
  if (!graph) return null;
  const provider = DNS_PROVIDERS[zone.provider];
  const hostIps = graph.hosts.flatMap((h) =>
    h.publicIp === null ? [] : [{ name: h.name, ip: h.publicIp }],
  );
  const defaultTtl = zone.provider === 'cloudflare' ? 1 : 300;
  const cnameTargets = cnameSuggestions(graph);

  // Invalid records would make the saved project fail validation on reload, so edits are checked first.
  const apply = (record: DnsRecord, change: Partial<DnsRecord>): string | null => {
    const candidate = { ...record, ...change };
    const error = validateDnsRecord(zone, candidate);
    if (error !== null) return error;
    labStore.getState().updateDnsZone(zone.id, (draft) => {
      const target = draft.records.find((r) => r.id === record.id);
      if (target) Object.assign(target, change);
    });
    return null;
  };

  const applyOrToast = (record: DnsRecord, change: Partial<DnsRecord>): void => {
    const error = apply(record, change);
    if (error !== null) labStore.getState().showToast('error', error);
  };

  return (
    <div className="space-y-4">
      <Field label="Domain">
        <CommitInput
          label="Zone domain"
          mono
          value={zone.domain}
          onCommit={(domain) => {
            const next = domain.trim().toLowerCase();
            if (!isHostname(next, { requireDot: true }))
              return 'A zone domain looks like example.com.';
            labStore.getState().updateDnsZone(zone.id, (draft) => {
              draft.domain = next;
            });
            return null;
          }}
        />
      </Field>
      <Field label="Provider">
        <div className="rounded-md border border-white/10 bg-white/5 px-2.5 py-1.5 text-sm text-white/60">
          {provider.label}
        </div>
      </Field>
      <div className="space-y-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-white/50">
          Records
        </div>
        <ul className="space-y-2">
          {zone.records.map((record) => {
            const resolution = describeResolution(graph, zone, record);
            return (
              <li
                key={record.id}
                className="space-y-2 rounded-lg border border-white/10 bg-white/[0.02] p-3"
              >
                <div className="flex items-start gap-2">
                  <div className="grid min-w-0 flex-1 grid-cols-2 gap-2">
                    <Field label="Name" help="dnsRecord">
                      <CommitInput
                        label="Record name"
                        mono
                        value={record.name}
                        onCommit={(name) =>
                          name.trim() === ''
                            ? 'Use @ for the apex.'
                            : apply(record, { name: name.trim() })
                        }
                      />
                    </Field>
                    <Field label="Type">
                      <Select
                        label="Record type"
                        value={record.type}
                        options={TYPES}
                        onChange={(type) => {
                          const value =
                            type === 'A' ? (hostIps[0]?.ip ?? DEFAULT_IP) : DEFAULT_VALUES[type];
                          applyOrToast(record, {
                            type,
                            value,
                            proxied: record.proxied && type !== 'TXT',
                          });
                        }}
                      />
                    </Field>
                  </div>
                  <button
                    type="button"
                    title="Remove record"
                    aria-label="Remove record"
                    className="mt-6 text-white/35 hover:text-red-400"
                    onClick={() => {
                      labStore.getState().updateDnsZone(zone.id, (draft) => {
                        draft.records = draft.records.filter((r) => r.id !== record.id);
                      });
                    }}
                  >
                    <Trash2 className="size-4" />
                  </button>
                </div>
                <Field label="Value">
                  <CommitInput
                    label="Record value"
                    mono
                    value={record.value}
                    onCommit={(value) => apply(record, { value: value.trim() })}
                  />
                  {record.type === 'A' && hostIps.length > 0 && (
                    <Select
                      label="Pick a server IP"
                      value=""
                      options={[
                        { value: '', label: 'Use a server IP…' },
                        ...hostIps.map((h) => ({ value: h.ip, label: `${h.name} · ${h.ip}` })),
                      ]}
                      onChange={(ip) => {
                        if (ip !== '') applyOrToast(record, { value: ip });
                      }}
                    />
                  )}
                  {record.type === 'CNAME' && cnameTargets.length > 0 && (
                    <Select
                      label="Pick a tunnel or load balancer"
                      value=""
                      options={[
                        { value: '', label: 'Point at a tunnel or ALB…' },
                        ...cnameTargets.map((t) => ({ value: t.value, label: t.label })),
                      ]}
                      onChange={(value) => {
                        if (value === '') return;
                        const tunnel = value.endsWith('.cfargotunnel.com');
                        applyOrToast(record, {
                          value,
                          proxied: record.proxied || (tunnel && provider.supportsProxy),
                        });
                      }}
                    />
                  )}
                </Field>
                <div className="grid grid-cols-2 items-end gap-2">
                  <Field label="TTL (s)" help="dnsTtl">
                    <NumberInput
                      label="Record TTL"
                      value={record.ttl}
                      disabled={record.proxied}
                      displayValue={record.proxied ? 'Auto' : undefined}
                      min={1}
                      max={86400}
                      onCommit={(ttl) => {
                        const error = apply(record, { ttl });
                        if (error !== null) labStore.getState().showToast('error', error);
                      }}
                    />
                  </Field>
                  {provider.supportsProxy && (
                    <Field label="Proxy" help="dnsProxied">
                      <Toggle
                        label="Proxied"
                        checked={record.proxied}
                        onChange={(proxied) => {
                          applyOrToast(record, { proxied });
                        }}
                      />
                    </Field>
                  )}
                </div>
                <p
                  className="truncate font-mono text-[11px] text-white/45"
                  title={fqdnOf(zone, record)}
                >
                  {fqdnOf(zone, record)}
                </p>
                {resolution !== null && (
                  <p
                    className={`text-xs ${resolution.startsWith('⚠') ? 'text-amber-300' : 'text-emerald-300'}`}
                  >
                    {resolution}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
        <button
          type="button"
          className="flex w-full items-center justify-center gap-2 rounded-md border border-white/10 px-3 py-2 text-sm text-white/80 hover:bg-white/5"
          onClick={() => {
            const record: DnsRecord = {
              id: browserRandom.id(),
              name: '@',
              type: 'A',
              value: hostIps[0]?.ip ?? DEFAULT_IP,
              ttl: defaultTtl,
              proxied: false,
            };
            const error = validateDnsRecord(zone, record);
            if (error !== null) {
              labStore.getState().showToast('error', error);
              return;
            }
            labStore.getState().updateDnsZone(zone.id, (draft) => {
              draft.records.push(record);
            });
          }}
        >
          <Plus className="size-4" />
          Add record
        </button>
      </div>
      <button
        type="button"
        className="flex w-full items-center justify-center gap-2 rounded-md border border-red-500/30 px-3 py-2 text-sm text-red-300 hover:bg-red-500/10"
        onClick={() => {
          labStore.getState().removeDnsZone(zone.id);
        }}
      >
        <Trash2 className="size-4" />
        Delete zone
      </button>
    </div>
  );
}

export function DnsZoneInspector({ zone }: { zone: DnsZone }) {
  return (
    <InspectorShell
      resetKey={zone.id}
      eyebrow="DNS zone"
      title={zone.domain}
      tabs={[
        { id: 'settings', label: 'Records', content: <Body zone={zone} /> },
        ...(zone.cloudflare === null
          ? []
          : [
              {
                id: 'cloudflare',
                label: 'Cloudflare',
                content: <CloudflareZoneSettings zone={zone} />,
              },
            ]),
      ]}
    />
  );
}
