import { fqdnOf } from '../graph/derived';
import type { CloudflareSettings, DnsZone, InfraGraph } from '../model/types';
import { CLOUDFLARE_DOCS } from '../net/docs';

const SSL_MODE_TEXT: Record<CloudflareSettings['sslMode'], { label: string; text: string }> = {
  off: {
    label: 'Off',
    text: 'No encryption at all: visitors reach Cloudflare over HTTP and Cloudflare reaches your server over HTTP. HTTPS is not served at the edge.',
  },
  flexible: {
    label: 'Flexible',
    text: 'HTTPS from the visitor to Cloudflare, plain HTTP on port 80 from Cloudflare to your server. The second leg is readable on the internet. A proxy that redirects HTTP to HTTPS (Caddy with a site name) makes this an infinite redirect loop.',
  },
  full: {
    label: 'Full',
    text: 'HTTPS on port 443 to your server, but any certificate is accepted, even a self-signed one. Encrypted, yet Cloudflare cannot tell your server from an impostor.',
  },
  strict: {
    label: 'Full (strict)',
    text: 'HTTPS on port 443 to your server, and the certificate must be valid: issued by a public CA or by Cloudflare Origin CA. The setting to aim for.',
  },
};

const WAF_ACTION: Record<CloudflareSettings['wafRules'][number]['action'], string> = {
  block: 'Block',
  challenge: 'Managed Challenge',
  skip: 'Skip',
};

function expression(pathPrefix: string, sourceCidr: string): string {
  const parts = [
    ...(pathPrefix === '' ? [] : [`starts_with(http.request.uri.path, "${pathPrefix}")`]),
    ...(sourceCidr === '' ? [] : [`ip.src in {${sourceCidr}}`]),
  ];
  return parts.length === 0 ? 'true' : parts.map((part) => `(${part})`).join(' and ');
}

export function cloudflareDoc(zone: DnsZone, graph: InfraGraph): string {
  const settings = zone.cloudflare;
  if (settings === null) return '';
  const mode = SSL_MODE_TEXT[settings.sslMode];
  const out: string[] = [];
  out.push(`# Cloudflare settings for ${zone.domain}`, '');
  out.push(
    'These settings live in the Cloudflare dashboard. No other generated file applies them: use this page as a checklist.',
    '',
  );
  out.push('## SSL/TLS', '');
  out.push(`Mode: **${mode.label}**. ${mode.text}`, '');
  out.push('Dashboard: SSL/TLS > Overview > Configure.', `Docs: ${CLOUDFLARE_DOCS.sslModes}`, '');
  out.push(
    `Always Use HTTPS: **${settings.alwaysUseHttps ? 'on' : 'off'}**. ${settings.alwaysUseHttps ? 'Every http:// request is redirected to https:// at the edge, before it reaches your server.' : 'http:// requests are passed on as they are.'}`,
    '',
    'Dashboard: SSL/TLS > Edge Certificates > Always Use HTTPS.',
    `Docs: ${CLOUDFLARE_DOCS.alwaysHttps}`,
    '',
  );

  out.push('## WAF custom rules', '');
  if (settings.wafRules.length === 0) out.push('No custom rules.', '');
  else {
    out.push(
      'Rules run top to bottom and the first match decides; the request never reaches your server when it is blocked.',
      '',
    );
    settings.wafRules.forEach((rule, index) => {
      out.push(
        `${String(index + 1)}. ${rule.description === '' ? 'Rule' : rule.description}: ${WAF_ACTION[rule.action]} when \`${expression(rule.pathPrefix, rule.sourceCidr)}\``,
      );
    });
    out.push(
      '',
      'Dashboard: Security > WAF > Custom rules > Create rule > Edit expression.',
      `Docs: ${CLOUDFLARE_DOCS.waf}`,
      '',
    );
  }

  out.push('## Cache rules', '');
  if (settings.cacheRules.length === 0) out.push('No cache rules.', '');
  else {
    for (const rule of settings.cacheRules) {
      out.push(
        `- Paths starting with \`${rule.pathPrefix === '' ? '/' : rule.pathPrefix}\`: cache at the edge for ${String(rule.edgeTtlSec)} s (Edge TTL, "Override origin"). Infra Lab simulates ${String(rule.hitRatioPercent)}% of these requests as cache hits; the real ratio depends on your traffic.`,
      );
    }
    out.push(
      '',
      'Dashboard: Caching > Cache Rules > Create rule.',
      `Docs: ${CLOUDFLARE_DOCS.cache}`,
      '',
    );
  }

  out.push('## Proxied records', '');
  const proxied = zone.records.filter((record) => record.proxied);
  if (proxied.length === 0) out.push('No record is proxied: Cloudflare only answers DNS here.', '');
  for (const record of proxied) {
    const tunnel = record.value.endsWith('.cfargotunnel.com');
    out.push(
      `- ${fqdnOf(zone, record)} (${record.type} ${record.value})${tunnel ? ': goes through a Cloudflare Tunnel, no inbound port is needed on the server' : ''}`,
    );
  }
  if (proxied.length > 0) out.push('');
  const tunnels = graph.nodes.filter(
    (node) => node.kind === 'proxy' && node.engine === 'cloudflared',
  );
  if (tunnels.length > 0) {
    out.push(
      '## Tunnels',
      '',
      ...tunnels.map((tunnel) => `- ${tunnel.name}: ${tunnel.id}.cfargotunnel.com`),
      '',
      `Docs: ${CLOUDFLARE_DOCS.tunnelCreate}`,
      '',
    );
  }
  return out.join('\n');
}
