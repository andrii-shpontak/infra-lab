import { fqdnOf } from '../../graph/derived';
import type { DnsRecord, DnsZone } from '../../model/types';
import type { TfContext } from './context';
import { addVariable } from './context';
import { Hcl, tfId, tfResource, tfStr } from './hcl';

function recordNames(zone: DnsZone): Map<DnsRecord, string> {
  const seen = new Map<string, number>();
  const names = new Map<DnsRecord, string>();
  for (const record of zone.records) {
    const label = record.name === '@' ? 'apex' : record.name.replace('*', 'wildcard');
    const base = `${tfId(zone.domain)}_${tfId(label)}_${record.type.toLowerCase()}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    names.set(record, count === 1 ? base : `${base}_${String(count)}`);
  }
  return names;
}

const valueOf = (ctx: TfContext, record: DnsRecord): string =>
  ctx.valueRefs.get(record.value) ?? tfStr(record.value);

function writeCloudflare(ctx: TfContext, w: Hcl, zone: DnsZone): void {
  const names = recordNames(zone);
  for (const record of zone.records) {
    w.gap();
    w.span({ type: 'dnsZone', id: zone.id }, () => {
      w.block(tfResource('cloudflare_record', names.get(record) ?? ''), () => {
        w.attrs([
          ['zone_id', `data.cloudflare_zone.${tfId(zone.domain)}.id`],
          ['name', tfStr(record.name)],
          ['type', tfStr(record.type)],
          ['content', valueOf(ctx, record)],
          ['ttl', String(record.proxied ? 1 : record.ttl)],
          ['proxied', String(record.proxied)],
        ]);
      });
    });
  }
}

function writeRoute53(ctx: TfContext, w: Hcl, zone: DnsZone): void {
  const id = tfId(zone.domain);
  const names = recordNames(zone);
  w.gap();
  w.span({ type: 'dnsZone', id: zone.id }, () => {
    w.block(tfResource('aws_route53_zone', id), () => {
      w.attrs([['name', tfStr(zone.domain)]]);
    });
    for (const record of zone.records) {
      w.gap();
      w.block(tfResource('aws_route53_record', names.get(record) ?? ''), () => {
        w.attrs([
          ['zone_id', `aws_route53_zone.${id}.zone_id`],
          ['name', tfStr(fqdnOf(zone, record))],
          ['type', tfStr(record.type)],
          ['ttl', String(record.ttl)],
          ['records', `[${valueOf(ctx, record)}]`],
        ]);
      });
    }
  });
  ctx.outputs.push({
    name: `${id}_name_servers`,
    value: `aws_route53_zone.${id}.name_servers`,
    description: `Name servers to set at the registrar of ${zone.domain}`,
    at: { type: 'dnsZone', id: zone.id },
  });
}

function writeHetznerDns(ctx: TfContext, w: Hcl, zone: DnsZone): void {
  const id = tfId(zone.domain);
  const names = recordNames(zone);
  w.gap();
  w.span({ type: 'dnsZone', id: zone.id }, () => {
    w.block(tfResource('hetznerdns_zone', id), () => {
      w.attrs([
        ['name', tfStr(zone.domain)],
        ['ttl', '3600'],
      ]);
    });
    for (const record of zone.records) {
      const target = ctx.valueRefs.get(record.value);
      // Hetzner DNS wants a fully qualified CNAME target.
      const value =
        target ??
        tfStr(
          record.type === 'CNAME' && !record.value.endsWith('.')
            ? `${record.value}.`
            : record.value,
        );
      w.gap();
      w.block(tfResource('hetznerdns_record', names.get(record) ?? ''), () => {
        w.attrs([
          ['zone_id', `hetznerdns_zone.${id}.id`],
          ['name', tfStr(record.name)],
          ['type', tfStr(record.type)],
          ['value', value],
          ['ttl', String(record.ttl)],
        ]);
      });
    }
  });
}

export function dnsFile(ctx: TfContext): Hcl | null {
  const { dnsZones } = ctx.graph;
  if (dnsZones.length === 0) return null;
  const w = new Hcl();
  const hetzner = dnsZones.some((zone) => zone.provider === 'hetzner-dns');
  if (hetzner) {
    ctx.providers.add('hetznerdns');
    addVariable(ctx, {
      name: 'hetznerdns_token',
      description: 'Hetzner DNS API token (dns.hetzner.com > API tokens)',
      sensitive: true,
    });
    w.block('provider "hetznerdns"', () => {
      w.attrs([['apitoken', 'var.hetznerdns_token']]);
    });
  }
  for (const zone of dnsZones) {
    if (zone.provider === 'cloudflare') writeCloudflare(ctx, w, zone);
    else if (zone.provider === 'route53') writeRoute53(ctx, w, zone);
    else writeHetznerDns(ctx, w, zone);
  }
  return w.nextLine === 1 ? null : w;
}
