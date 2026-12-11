import { CLOUDFLARE_DOCS } from '../../net/docs';
import type { DnsZone } from '../../model/types';
import { addVariable, type TfContext } from './context';
import { Hcl, tfData, tfId, tfResource, tfStr } from './hcl';

export const cloudflareZones = (ctx: TfContext): DnsZone[] =>
  ctx.graph.dnsZones.filter((zone) => zone.provider === 'cloudflare');

export function cloudflareFile(ctx: TfContext): Hcl | null {
  const zones = cloudflareZones(ctx);
  if (zones.length === 0) return null;
  ctx.providers.add('cloudflare');
  addVariable(ctx, {
    name: 'cloudflare_api_token',
    description: 'Cloudflare API token with Zone:Read, DNS:Edit and Zone Settings:Edit',
    sensitive: true,
  });
  const w = new Hcl();
  w.block('provider "cloudflare"', () => {
    w.attrs([['api_token', 'var.cloudflare_api_token']]);
  });
  for (const zone of zones) {
    const id = tfId(zone.domain);
    w.line();
    w.span({ type: 'dnsZone', id: zone.id }, () => {
      w.block(tfData('cloudflare_zone', id), () => {
        w.attrs([['name', tfStr(zone.domain)]]);
      });
      const settings = zone.cloudflare;
      if (settings === null) return;
      w.line();
      w.block(tfResource('cloudflare_zone_settings_override', id), () => {
        w.attrs([['zone_id', `data.cloudflare_zone.${id}.id`]]);
        w.line();
        w.block('settings', () => {
          w.attrs([
            ['ssl', tfStr(settings.sslMode)],
            ['always_use_https', tfStr(settings.alwaysUseHttps ? 'on' : 'off')],
          ]);
        });
      });
      if (settings.wafRules.length > 0 || settings.cacheRules.length > 0) {
        w.line();
        w.comment(
          `${String(settings.wafRules.length)} WAF rule(s) and ${String(settings.cacheRules.length)} cache rule(s) are not generated:`,
        );
        w.comment('the provider resources for them (rulesets) differ between provider majors.');
        w.comment(`WAF: ${CLOUDFLARE_DOCS.waf}`);
        w.comment(`Cache: ${CLOUDFLARE_DOCS.cache}`);
      }
    });
    if (
      zone.cloudflare !== null &&
      (zone.cloudflare.wafRules.length > 0 || zone.cloudflare.cacheRules.length > 0)
    ) {
      ctx.notes.push({
        message: `${zone.domain}: the WAF and cache rules are not in Terraform (rulesets are not stable across provider versions): recreate them from dns/${zone.domain}/cloudflare.md.`,
        at: { type: 'dnsZone', id: zone.id },
      });
    }
  }
  return w;
}
