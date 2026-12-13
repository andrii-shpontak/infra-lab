/** FNV-1a: stable output (ids, latencies) for the same project, so a re-run looks the same. */
export function hash(text: string): number {
  let value = 2166136261;
  for (const char of text) value = Math.imul(value ^ (char.codePointAt(0) ?? 0), 16777619) >>> 0;
  // FNV-1a alone barely changes the low bits for inputs that differ in the last character.
  value = Math.imul(value ^ (value >>> 15), 2246822507) >>> 0;
  return Math.imul(value ^ (value >>> 13), 3266489909) >>> 0;
}

export function hex(text: string, length: number): string {
  let result = '';
  for (let round = 0; result.length < length; round += 1) {
    result += hash(`${String(round)}:${text}`)
      .toString(16)
      .padStart(8, '0');
  }
  return result.slice(0, length);
}

/** The Linux bridge Docker creates for a network: `ip addr`, `docker network ls` and iptables all show this id. */
export const bridgeName = (networkId: string): string => `br-${hex(networkId, 12)}`;

/** Left-aligned columns separated by three spaces, like `docker ps`; the last column is not padded. */
export function columns(rows: string[][]): string {
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, index) => {
      widths[index] = Math.max(widths[index] ?? 0, cell.length);
    });
  }
  return rows
    .map((row) =>
      row
        .map((cell, index) =>
          index === row.length - 1 ? cell : cell.padEnd((widths[index] ?? 0) + 3),
        )
        .join(''),
    )
    .join('\n');
}
