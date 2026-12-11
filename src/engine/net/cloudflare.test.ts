import { describe, expect, it } from 'vitest';
import {
  CLOUDFLARE_HTTPS_PORTS,
  CLOUDFLARE_HTTP_PORTS,
  CLOUDFLARE_IPV4_RANGES,
  cloudflareFirewallRules,
} from './cloudflare';
import { parseCidr } from './ipv4';

describe('Cloudflare constants', () => {
  it('lists 15 valid, aligned IPv4 ranges', () => {
    expect(CLOUDFLARE_IPV4_RANGES).toHaveLength(15);
    for (const range of CLOUDFLARE_IPV4_RANGES) expect(parseCidr(range)).not.toBeNull();
  });
  it('lists the documented HTTP and HTTPS ports', () => {
    expect(CLOUDFLARE_HTTP_PORTS).toEqual([80, 8080, 8880, 2052, 2082, 2086, 2095]);
    expect(CLOUDFLARE_HTTPS_PORTS).toEqual([443, 2053, 2083, 2087, 2096, 8443]);
  });
});

describe('cloudflareFirewallRules', () => {
  const ids = (): (() => string) => {
    let n = 0;
    return () => `r${String((n += 1))}`;
  };

  it('makes one tcp rule per range', () => {
    const rules = cloudflareFirewallRules([], 443, ids());
    expect(rules).toHaveLength(15);
    expect(rules.map((r) => r.source)).toEqual([...CLOUDFLARE_IPV4_RANGES]);
    expect(rules.every((r) => r.ports.from === 443 && r.ports.to === 443)).toBe(true);
    expect(rules.every((r) => r.description === 'Cloudflare' && r.protocol === 'tcp')).toBe(true);
    expect(new Set(rules.map((r) => r.id)).size).toBe(15);
  });

  it('skips rules that already exist for the same port', () => {
    const first = cloudflareFirewallRules([], 443, ids()).slice(0, 3);
    const rules = cloudflareFirewallRules(first, 443, ids());
    expect(rules).toHaveLength(12);
    expect(cloudflareFirewallRules(first, 80, ids())).toHaveLength(15);
  });

  it('adds nothing when every range is already allowed', () => {
    const all = cloudflareFirewallRules([], 443, ids());
    expect(cloudflareFirewallRules(all, 443, ids())).toEqual([]);
  });
});
