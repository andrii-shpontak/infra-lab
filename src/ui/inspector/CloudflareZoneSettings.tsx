import { ArrowDown, ArrowUp, Lock, LockOpen, Plus, Trash2 } from 'lucide-react';
import { parseCidr, type CacheRule, type DnsZone, type WafRule } from '../../engine';
import { browserRandom, labStore } from '../../store';
import { CommitInput, Field, NumberInput, Select, Toggle } from '../fields';
import { HelpTip } from '../HelpTip';
import { SSL_MODES } from './cloudLogic';

const sectionTitle = 'text-xs font-semibold uppercase tracking-wide text-white/50';
const rowCard = 'space-y-2 rounded-lg border border-white/10 bg-white/[0.02] p-3';
const addButton =
  'flex w-full items-center justify-center gap-2 rounded-md border border-white/10 px-3 py-2 text-sm text-white/80 hover:bg-white/5';

const WAF_ACTIONS: readonly { value: WafRule['action']; label: string }[] = [
  { value: 'block', label: 'Block' },
  { value: 'challenge', label: 'Managed challenge' },
  { value: 'skip', label: 'Skip (allow)' },
];

const SSL_OPTIONS = SSL_MODES.map(({ value, label }) => ({ value, label }));

function Leg({ encrypted }: { encrypted: boolean }) {
  const Icon = encrypted ? Lock : LockOpen;
  return (
    <span
      className={`flex items-center gap-1 text-[11px] ${encrypted ? 'text-emerald-300' : 'text-amber-300'}`}
    >
      <span className="h-px w-4 bg-current" />
      <Icon className="size-3.5" />
      {encrypted ? 'https' : 'http'}
      <span className="h-px w-4 bg-current" />
    </span>
  );
}

function SslSection({ zone }: { zone: DnsZone }) {
  const settings = zone.cloudflare;
  if (!settings) return null;
  const mode = SSL_MODES.find((candidate) => candidate.value === settings.sslMode);
  return (
    <section className="space-y-3">
      <h3 className={sectionTitle}>SSL/TLS</h3>
      <Field label="Encryption mode" help="cloudflareSsl">
        <Select
          label="SSL/TLS mode"
          value={settings.sslMode}
          options={SSL_OPTIONS}
          onChange={(sslMode) => {
            labStore.getState().updateDnsZone(zone.id, (draft) => {
              if (draft.cloudflare) draft.cloudflare.sslMode = sslMode;
            });
          }}
        />
      </Field>
      {mode && (
        <>
          <div className="flex items-center justify-between rounded-md border border-white/10 bg-white/[0.03] px-3 py-2 text-xs text-white/70">
            <span>Browser</span>
            <Leg encrypted={mode.browserEncrypted} />
            <span className="text-orange-300">Cloudflare</span>
            <Leg encrypted={mode.originEncrypted} />
            <span>Origin</span>
          </div>
          <p className="text-xs text-white/50">{mode.explanation}</p>
        </>
      )}
      <Toggle
        label="Always Use HTTPS"
        checked={settings.alwaysUseHttps}
        onChange={(alwaysUseHttps) => {
          labStore.getState().updateDnsZone(zone.id, (draft) => {
            if (draft.cloudflare) draft.cloudflare.alwaysUseHttps = alwaysUseHttps;
          });
        }}
      />
      <p className="text-xs text-white/45">
        Redirects http:// to https:// at Cloudflare, before the request reaches the origin.
      </p>
    </section>
  );
}

function WafSection({ zone }: { zone: DnsZone }) {
  const rules = zone.cloudflare?.wafRules ?? [];
  const edit = (id: string, change: (rule: WafRule) => void): void => {
    labStore.getState().updateDnsZone(zone.id, (draft) => {
      const rule = draft.cloudflare?.wafRules.find((r) => r.id === id);
      if (rule) change(rule);
    });
  };
  const move = (index: number, by: -1 | 1): void => {
    labStore.getState().updateDnsZone(zone.id, (draft) => {
      const list = draft.cloudflare?.wafRules;
      const moved = list?.[index];
      const other = list?.[index + by];
      if (list && moved && other) {
        list[index] = other;
        list[index + by] = moved;
      }
    });
  };
  return (
    <section className="space-y-3">
      <div className="flex items-center gap-1.5">
        <h3 className={sectionTitle}>WAF rules</h3>
        <HelpTip topic="cloudflareWaf" />
      </div>
      <p className="text-xs text-white/45">Checked top to bottom: the first match decides.</p>
      <ul className="space-y-2">
        {rules.map((rule, index) => (
          <li key={rule.id} className={rowCard}>
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <Field label="Description">
                  <CommitInput
                    label="WAF rule description"
                    value={rule.description}
                    onCommit={(description) => {
                      edit(rule.id, (r) => {
                        r.description = description;
                      });
                      return null;
                    }}
                  />
                </Field>
              </div>
              <div className="mt-5 flex shrink-0 items-center gap-1 text-white/35">
                <button
                  type="button"
                  title="Move up"
                  aria-label="Move rule up"
                  disabled={index === 0}
                  className="hover:text-white disabled:opacity-30"
                  onClick={() => {
                    move(index, -1);
                  }}
                >
                  <ArrowUp className="size-4" />
                </button>
                <button
                  type="button"
                  title="Move down"
                  aria-label="Move rule down"
                  disabled={index === rules.length - 1}
                  className="hover:text-white disabled:opacity-30"
                  onClick={() => {
                    move(index, 1);
                  }}
                >
                  <ArrowDown className="size-4" />
                </button>
                <button
                  type="button"
                  title="Remove rule"
                  aria-label="Remove WAF rule"
                  className="hover:text-red-400"
                  onClick={() => {
                    labStore.getState().updateDnsZone(zone.id, (draft) => {
                      if (draft.cloudflare) {
                        draft.cloudflare.wafRules = draft.cloudflare.wafRules.filter(
                          (r) => r.id !== rule.id,
                        );
                      }
                    });
                  }}
                >
                  <Trash2 className="size-4" />
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Path prefix">
                <CommitInput
                  label="WAF path prefix"
                  mono
                  value={rule.pathPrefix}
                  placeholder="any path"
                  onCommit={(pathPrefix) => {
                    const next = pathPrefix.trim();
                    if (next !== '' && !next.startsWith('/'))
                      return 'The prefix must start with /.';
                    edit(rule.id, (r) => {
                      r.pathPrefix = next;
                    });
                    return null;
                  }}
                />
              </Field>
              <Field label="Source CIDR">
                <CommitInput
                  label="WAF source CIDR"
                  mono
                  value={rule.sourceCidr}
                  placeholder="any client"
                  onCommit={(sourceCidr) => {
                    const next = sourceCidr.trim();
                    if (next !== '' && parseCidr(next) === null) {
                      return 'Use an IPv4 CIDR such as 198.51.100.0/24, or leave it empty.';
                    }
                    edit(rule.id, (r) => {
                      r.sourceCidr = next;
                    });
                    return null;
                  }}
                />
              </Field>
            </div>
            <Field label="Action">
              <Select
                label="WAF action"
                value={rule.action}
                options={WAF_ACTIONS}
                onChange={(action) => {
                  edit(rule.id, (r) => {
                    r.action = action;
                  });
                }}
              />
            </Field>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className={addButton}
        onClick={() => {
          labStore.getState().updateDnsZone(zone.id, (draft) => {
            draft.cloudflare?.wafRules.push({
              id: browserRandom.id(),
              description: 'Block /admin',
              pathPrefix: '/admin',
              sourceCidr: '',
              action: 'block',
            });
          });
        }}
      >
        <Plus className="size-4" />
        Add WAF rule
      </button>
    </section>
  );
}

function CacheSection({ zone }: { zone: DnsZone }) {
  const rules = zone.cloudflare?.cacheRules ?? [];
  const edit = (id: string, change: (rule: CacheRule) => void): void => {
    labStore.getState().updateDnsZone(zone.id, (draft) => {
      const rule = draft.cloudflare?.cacheRules.find((r) => r.id === id);
      if (rule) change(rule);
    });
  };
  return (
    <section className="space-y-3">
      <div className="flex items-center gap-1.5">
        <h3 className={sectionTitle}>Cache rules</h3>
        <HelpTip topic="cloudflareCache" />
      </div>
      <ul className="space-y-2">
        {rules.map((rule) => (
          <li key={rule.id} className={rowCard}>
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <Field label="Path prefix">
                  <CommitInput
                    label="Cache path prefix"
                    mono
                    value={rule.pathPrefix}
                    placeholder="any path"
                    onCommit={(pathPrefix) => {
                      const next = pathPrefix.trim();
                      if (next !== '' && !next.startsWith('/')) {
                        return 'The prefix must start with /.';
                      }
                      edit(rule.id, (r) => {
                        r.pathPrefix = next;
                      });
                      return null;
                    }}
                  />
                </Field>
              </div>
              <button
                type="button"
                title="Remove rule"
                aria-label="Remove cache rule"
                className="mt-6 text-white/35 hover:text-red-400"
                onClick={() => {
                  labStore.getState().updateDnsZone(zone.id, (draft) => {
                    if (draft.cloudflare) {
                      draft.cloudflare.cacheRules = draft.cloudflare.cacheRules.filter(
                        (r) => r.id !== rule.id,
                      );
                    }
                  });
                }}
              >
                <Trash2 className="size-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Edge TTL (s)">
                <NumberInput
                  label="Cache edge TTL"
                  value={rule.edgeTtlSec}
                  min={0}
                  max={31536000}
                  onCommit={(edgeTtlSec) => {
                    edit(rule.id, (r) => {
                      r.edgeTtlSec = edgeTtlSec;
                    });
                  }}
                />
              </Field>
              <Field label="Hit ratio (%)">
                <NumberInput
                  label="Cache hit ratio"
                  value={rule.hitRatioPercent}
                  min={0}
                  max={100}
                  onCommit={(hitRatioPercent) => {
                    edit(rule.id, (r) => {
                      r.hitRatioPercent = hitRatioPercent;
                    });
                  }}
                />
              </Field>
            </div>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className={addButton}
        onClick={() => {
          labStore.getState().updateDnsZone(zone.id, (draft) => {
            draft.cloudflare?.cacheRules.push({
              id: browserRandom.id(),
              pathPrefix: '/static',
              edgeTtlSec: 3600,
              hitRatioPercent: 90,
            });
          });
        }}
      >
        <Plus className="size-4" />
        Add cache rule
      </button>
    </section>
  );
}

export function CloudflareZoneSettings({ zone }: { zone: DnsZone }) {
  if (zone.cloudflare === null) return null;
  return (
    <div className="space-y-6">
      <SslSection zone={zone} />
      <WafSection zone={zone} />
      <CacheSection zone={zone} />
    </div>
  );
}
