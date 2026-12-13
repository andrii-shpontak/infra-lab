import { describe, expect, it } from 'vitest';
import { allowIn, findingsOf, productionStack } from '../../testing';
import { acmeCannotValidate } from './acme-cannot-validate';

function withRecord(graph: ReturnType<typeof productionStack>['graph'], value: string): void {
  graph.dnsZones.push({
    id: 'zone',
    domain: 'example.com',
    provider: 'route53',
    cloudflare: null,
    records: [{ id: 'r', name: 'api', type: 'A', value, ttl: 300, proxied: false }],
  });
}

describe('acme-cannot-validate', () => {
  it('flags a named route whose name does not resolve', () => {
    const { graph, caddy } = productionStack();
    const [finding] = findingsOf(acmeCannotValidate, graph);
    expect(finding?.severity).toBe('error');
    expect(finding?.message).toContain('api.example.com');
    expect(finding?.message).toContain('NXDOMAIN');
    expect(finding?.at).toEqual([{ type: 'service', id: caddy.id }]);
    expect(finding?.trace?.target).toBe('https://api.example.com');
  });

  it('is quiet once the record points at the server', () => {
    const { graph, host } = productionStack();
    withRecord(graph, host.publicIp ?? '');
    expect(findingsOf(acmeCannotValidate, graph)).toEqual([]);
  });

  it('is quiet when Caddy can still use TLS-ALPN-01 on 443', () => {
    const { graph, host } = productionStack();
    withRecord(graph, host.publicIp ?? '');
    host.cloudFirewall.enabled = true;
    allowIn(host, 443);
    expect(findingsOf(acmeCannotValidate, graph)).toEqual([]);
  });

  it('skips proxies that do not use automatic TLS and undeployed proxies', () => {
    const noTls = productionStack();
    noTls.caddy.tls = 'off';
    expect(findingsOf(acmeCannotValidate, noTls.graph)).toEqual([]);

    const undeployed = productionStack();
    undeployed.caddy.placement = null;
    expect(findingsOf(acmeCannotValidate, undeployed.graph)).toEqual([]);
  });
});
