import type { Group } from './groups';
import type { EnvSecret } from './compose';
import type { LineSpan } from './types';
import { LineWriter } from './writer';

/** Plain values stay bare; anything compose would reinterpret goes in single quotes, which it reads literally. */
export function dotenvValue(value: string): string {
  if (!/[\s#'"$\\`]/.test(value)) return value;
  return `'${value.replaceAll("'", "\\'")}'`;
}

export function dotenvFile(
  group: Group,
  secrets: EnvSecret[],
): { content: string; spans: LineSpan[] } {
  const w = new LineWriter();
  const where = group.host === null ? 'a design that is not deployed' : group.host.name;
  w.line(`# Secrets for ${group.environment.name} on ${where}. Never commit this file.`);
  for (const node of group.nodes) {
    w.span({ type: 'service', id: node.id }, () => {
      for (const secret of secrets.filter((entry) => entry.node.id === node.id)) {
        if (secret.comment !== undefined) w.line(`# ${secret.comment}`);
        w.line(`${secret.name}=${dotenvValue(secret.value)}`);
      }
    });
  }
  return { content: w.toString(), spans: w.spans };
}
