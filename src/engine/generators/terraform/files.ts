import type { TfContext, TfProvider } from './context';
import { Hcl, tfStr } from './hcl';

interface ProviderPin {
  source: string;
  version: string;
}

/** Majors are pinned on purpose: cloudflare 5 renamed cloudflare_record, aws 6 changed regional behavior. */
const PINS: Readonly<Record<TfProvider, ProviderPin>> = {
  aws: { source: 'hashicorp/aws', version: '~> 5.80' },
  cloudflare: { source: 'cloudflare/cloudflare', version: '~> 4.40' },
  digitalocean: { source: 'digitalocean/digitalocean', version: '~> 2.43' },
  hcloud: { source: 'hetznercloud/hcloud', version: '~> 1.49' },
  hetznerdns: { source: 'timohirt/hetznerdns', version: '~> 2.2' },
};

const PROVIDER_ORDER: readonly TfProvider[] = [
  'aws',
  'cloudflare',
  'digitalocean',
  'hcloud',
  'hetznerdns',
];

export function versionsFile(ctx: TfContext): Hcl {
  const w = new Hcl();
  w.block('terraform', () => {
    w.attrs([['required_version', tfStr('>= 1.5')]]);
    const used = PROVIDER_ORDER.filter((name) => ctx.providers.has(name));
    if (used.length === 0) return;
    w.line();
    w.block('required_providers', () => {
      w.attrs(
        used.map(
          (name) =>
            [
              name,
              `{ source = ${tfStr(PINS[name].source)}, version = ${tfStr(PINS[name].version)} }`,
            ] as const,
        ),
      );
    });
  });
  return w;
}

export function variablesFile(ctx: TfContext): Hcl | null {
  if (ctx.variables.size === 0) return null;
  const w = new Hcl();
  for (const variable of [...ctx.variables.values()].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    w.gap();
    w.block(`variable "${variable.name}"`, () => {
      w.attrs([
        ['description', tfStr(variable.description)],
        ['type', variable.type ?? 'string'],
        ...(variable.sensitive ? [['sensitive', 'true'] as const] : []),
      ]);
    });
  }
  return w;
}

export function outputsFile(ctx: TfContext): Hcl | null {
  if (ctx.outputs.length === 0) return null;
  const w = new Hcl();
  for (const output of ctx.outputs) {
    w.gap();
    w.span(output.at, () => {
      w.block(`output "${output.name}"`, () => {
        w.attrs([
          ['description', tfStr(output.description)],
          ['value', output.value],
        ]);
      });
    });
  }
  return w;
}
