import { describe, expect, it } from 'vitest';
import {
  cidrContains,
  cidrsOverlap,
  formatIpv4,
  isPrivateIpv4,
  nextFreeIp,
  parseCidr,
  parseIpv4,
  rangesCover,
} from './ipv4';

describe('parseIpv4 / formatIpv4', () => {
  it('parses the extremes', () => {
    expect(parseIpv4('0.0.0.0')).toBe(0);
    expect(parseIpv4('255.255.255.255')).toBe(4294967295);
    expect(parseIpv4('10.0.0.1')).toBe(167772161);
  });
  it.each(['256.1.1.1', '01.2.3.4', '1.2.3', '1.2.3.4.5', '1.2.3.-4', 'a.b.c.d', '', '1.2.3.4 '])(
    'rejects %j',
    (value) => {
      expect(parseIpv4(value)).toBeNull();
    },
  );
  it('round-trips', () => {
    for (const ip of ['0.0.0.0', '255.255.255.255', '192.168.1.200', '203.0.113.7']) {
      expect(formatIpv4(parseIpv4(ip) ?? -1)).toBe(ip);
    }
  });
});

describe('parseCidr', () => {
  it('parses an aligned network', () => {
    expect(parseCidr('10.0.0.0/16')).toEqual({ network: 167772160, prefix: 16 });
    expect(parseCidr('0.0.0.0/0')).toEqual({ network: 0, prefix: 0 });
    expect(parseCidr('1.2.3.4/32')).toEqual({ network: parseIpv4('1.2.3.4'), prefix: 32 });
  });
  it('rejects an address that is not the start of its network', () => {
    expect(parseCidr('10.0.0.5/16')).toBeNull();
    expect(parseCidr('10.0.0.1/0')).toBeNull();
  });
  it.each([
    '10.0.0.0',
    '10.0.0.0/33',
    '10.0.0.0/-1',
    '10.0.0.0/08',
    '10.0.0.0/',
    '/16',
    'x/16',
    '10.0.0.0/16/1',
  ])('rejects %j', (value) => {
    expect(parseCidr(value)).toBeNull();
  });
});

describe('cidrContains', () => {
  it('includes the first and last address and excludes the neighbours', () => {
    expect(cidrContains('10.0.0.0/24', '10.0.0.0')).toBe(true);
    expect(cidrContains('10.0.0.0/24', '10.0.0.255')).toBe(true);
    expect(cidrContains('10.0.0.0/24', '10.0.1.0')).toBe(false);
    expect(cidrContains('10.0.1.0/24', '10.0.0.255')).toBe(false);
  });
  it('0.0.0.0/0 contains everything', () => {
    expect(cidrContains('0.0.0.0/0', '255.255.255.255')).toBe(true);
  });
  it('is false for invalid input', () => {
    expect(cidrContains('nope', '10.0.0.1')).toBe(false);
    expect(cidrContains('10.0.0.0/24', 'nope')).toBe(false);
  });
});

describe('cidrsOverlap', () => {
  it('detects containment in either direction', () => {
    expect(cidrsOverlap('10.0.0.0/16', '10.0.5.0/24')).toBe(true);
    expect(cidrsOverlap('10.0.5.0/24', '10.0.0.0/16')).toBe(true);
    expect(cidrsOverlap('10.0.0.0/16', '10.0.0.0/16')).toBe(true);
  });
  it('is false for disjoint and adjacent ranges', () => {
    expect(cidrsOverlap('10.0.0.0/24', '10.0.1.0/24')).toBe(false);
    expect(cidrsOverlap('10.0.0.0/16', '10.1.0.0/16')).toBe(false);
  });
  it('is false for invalid input', () => {
    expect(cidrsOverlap('x', '10.0.0.0/16')).toBe(false);
  });
});

describe('nextFreeIp', () => {
  it('skips the network address and the gateway', () => {
    expect(nextFreeIp('10.0.0.0/24', [])).toBe('10.0.0.2');
  });
  it('skips taken addresses', () => {
    expect(nextFreeIp('10.0.0.0/24', ['10.0.0.2', '10.0.0.3'])).toBe('10.0.0.4');
    expect(nextFreeIp('10.0.0.0/24', ['10.0.0.3'])).toBe('10.0.0.2');
  });
  it('never hands out the broadcast address', () => {
    const taken = Array.from({ length: 253 }, (_, i) => `10.0.0.${String(i + 2)}`);
    expect(taken).toContain('10.0.0.254');
    expect(nextFreeIp('10.0.0.0/24', taken.slice(0, 252))).toBe('10.0.0.254');
    expect(nextFreeIp('10.0.0.0/24', taken)).toBeNull();
  });
  it('fills a /30 with a single host address', () => {
    expect(nextFreeIp('10.0.0.0/30', [])).toBe('10.0.0.2');
    expect(nextFreeIp('10.0.0.0/30', ['10.0.0.2'])).toBeNull();
  });
  it('has no usable addresses in /31 and /32, and for an invalid CIDR', () => {
    expect(nextFreeIp('10.0.0.0/31', [])).toBeNull();
    expect(nextFreeIp('10.0.0.1/32', [])).toBeNull();
    expect(nextFreeIp('bad', [])).toBeNull();
  });
});

describe('rangesCover', () => {
  it('covers a range with one rule or a union of adjacent rules', () => {
    expect(rangesCover(['0.0.0.0/0'], ['203.0.113.7/32'])).toBe(true);
    expect(rangesCover(['0.0.0.0/1', '128.0.0.0/1'], ['0.0.0.0/0'])).toBe(true);
    expect(rangesCover(['10.0.0.0/25', '10.0.0.128/25'], ['10.0.0.0/24'])).toBe(true);
  });
  it('rejects gaps, partial overlaps and invalid input', () => {
    expect(rangesCover(['10.0.0.0/25', '10.0.1.0/25'], ['10.0.0.0/23'])).toBe(false);
    expect(rangesCover(['10.0.0.0/24'], ['0.0.0.0/0'])).toBe(false);
    expect(rangesCover([], ['10.0.0.1/32'])).toBe(false);
    expect(rangesCover(['bogus'], ['10.0.0.1/32'])).toBe(false);
    expect(rangesCover(['0.0.0.0/0'], ['bogus'])).toBe(false);
  });
  it('needs every required range to be covered', () => {
    expect(rangesCover(['10.0.0.0/8'], ['10.1.0.0/16', '192.168.0.0/16'])).toBe(false);
    expect(rangesCover(['10.0.0.0/8', '192.168.0.0/16'], ['10.1.0.0/16', '192.168.1.0/24'])).toBe(
      true,
    );
  });
});

describe('isPrivateIpv4', () => {
  it.each(['10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '127.0.0.1'])(
    '%s is private',
    (ip) => {
      expect(isPrivateIpv4(ip)).toBe(true);
    },
  );
  it.each(['8.8.8.8', '172.32.0.1', '203.0.113.1', '100.128.0.1', 'nope'])('%s is not', (ip) => {
    expect(isPrivateIpv4(ip)).toBe(false);
  });
});
