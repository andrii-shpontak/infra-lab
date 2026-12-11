import { LineWriter } from '../writer';

/** A Terraform label: letters, digits and underscores, never starting with a digit. */
export function tfId(name: string): string {
  const slug = name.replace(/[^A-Za-z0-9_]+/g, '_');
  return /^[A-Za-z_]/.test(slug) ? slug : `r_${slug}`;
}

/** A quoted HCL string; `${` and `%{` are escaped so model text is never read as interpolation. */
export function tfStr(text: string): string {
  const escaped = text
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('\n', '\\n')
    .replaceAll('${', () => '$${')
    .replaceAll('%{', () => '%%{');
  return `"${escaped}"`;
}

/** Items are HCL expressions already (quote literals with `tfStr`). */
export const tfList = (items: readonly string[]): string => `[${items.join(', ')}]`;

export const tfResource = (type: string, name: string): string => `resource "${type}" "${name}"`;

export const tfData = (type: string, name: string): string => `data "${type}" "${name}"`;

export class Hcl extends LineWriter {
  constructor() {
    super('  ');
  }

  block(header: string, body: () => void): this {
    this.line(`${header} {`);
    this.indent(body);
    return this.line('}');
  }

  /** Consecutive attributes; `terraform fmt` wants their `=` aligned. */
  attrs(pairs: readonly (readonly [string, string])[]): this {
    const width = Math.max(0, ...pairs.map(([key]) => key.length));
    for (const [key, value] of pairs) this.line(`${key.padEnd(width)} = ${value}`);
    return this;
  }

  /** A blank line between top-level blocks, but never at the top of the file. */
  gap(): this {
    return this.nextLine === 1 ? this : this.line();
  }

  comment(text: string): this {
    return this.line(`# ${text}`);
  }
}

export const tfPorts = (from: number, to: number): string =>
  from === to ? String(from) : `${String(from)}-${String(to)}`;
