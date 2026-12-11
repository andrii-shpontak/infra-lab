const OCTET = /^(0|[1-9]\d{0,2})$/;
const PREFIX = /^(0|[1-9]\d?)$/;

export interface Cidr {
  network: number;
  prefix: number;
}

/** Multiplication instead of shifts: bitwise operators produce signed 32-bit values. */
export function parseIpv4(value: string): number | null {
  const parts = value.split('.');
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!OCTET.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    result = result * 256 + octet;
  }
  return result;
}

export function formatIpv4(value: number): string {
  return [24, 16, 8, 0].map((shift) => String(Math.floor(value / 2 ** shift) % 256)).join('.');
}

export function parseCidr(value: string): Cidr | null {
  const parts = value.split('/');
  const [address, prefixText] = parts;
  if (parts.length !== 2 || address === undefined || prefixText === undefined) return null;
  if (!PREFIX.test(prefixText)) return null;
  const prefix = Number(prefixText);
  const ip = parseIpv4(address);
  if (prefix > 32 || ip === null) return null;
  const size = 2 ** (32 - prefix);
  if (ip % size !== 0) return null;
  return { network: ip, prefix };
}

const sizeOf = (cidr: Cidr): number => 2 ** (32 - cidr.prefix);

export function cidrContains(cidr: string, ip: string): boolean {
  const parsed = parseCidr(cidr);
  const address = parseIpv4(ip);
  if (parsed === null || address === null) return false;
  return address >= parsed.network && address < parsed.network + sizeOf(parsed);
}

export function cidrsOverlap(a: string, b: string): boolean {
  const left = parseCidr(a);
  const right = parseCidr(b);
  if (left === null || right === null) return false;
  return (
    left.network < right.network + sizeOf(right) && right.network < left.network + sizeOf(left)
  );
}

/** Skips the network address, `.1` (the gateway) and the broadcast address. `null` means the network is full. */
export function nextFreeIp(cidr: string, taken: readonly string[]): string | null {
  const parsed = parseCidr(cidr);
  if (parsed === null) return null;
  const used = new Set(taken.map(parseIpv4));
  const broadcast = parsed.network + sizeOf(parsed) - 1;
  for (let candidate = parsed.network + 2; candidate < broadcast; candidate += 1) {
    if (!used.has(candidate)) return formatIpv4(candidate);
  }
  return null;
}

function intervalOf(cidr: string): [number, number] | null {
  const parsed = parseCidr(cidr);
  return parsed === null ? null : [parsed.network, parsed.network + sizeOf(parsed) - 1];
}

/** Compares the union of `allowed` with each required CIDR, so two adjacent rules can jointly cover one range. */
export function rangesCover(allowed: readonly string[], required: readonly string[]): boolean {
  const sorted = allowed
    .map(intervalOf)
    .filter((interval): interval is [number, number] => interval !== null)
    .sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [start, end] of sorted) {
    const last = merged[merged.length - 1];
    if (last !== undefined && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return required.every((cidr) => {
    const wanted = intervalOf(cidr);
    return wanted !== null && merged.some(([start, end]) => start <= wanted[0] && wanted[1] <= end);
  });
}

const PRIVATE_RANGES = [
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '100.64.0.0/10',
  '127.0.0.0/8',
];

export function isPrivateIpv4(ip: string): boolean {
  return PRIVATE_RANGES.some((range) => cidrContains(range, ip));
}
