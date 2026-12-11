import { describe, expect, it } from 'vitest';
import { DNS_PROVIDERS, HOST_PROVIDERS } from './providers';

describe('providers', () => {
  it('describes the firewall and private network of each host provider', () => {
    expect(HOST_PROVIDERS.aws).toMatchObject({ cloudFirewall: 'always', vpcLabel: 'VPC' });
    expect(HOST_PROVIDERS.hetzner).toMatchObject({
      cloudFirewall: 'optional',
      vpcLabel: 'Private network',
    });
    expect(HOST_PROVIDERS.digitalocean).toMatchObject({
      cloudFirewall: 'optional',
      vpcLabel: 'VPC',
    });
    expect(HOST_PROVIDERS.home).toMatchObject({
      cloudFirewall: 'none',
      cloudFirewallLabel: null,
      vpcLabel: null,
    });
  });
  it('lists the regions from the contract', () => {
    expect(HOST_PROVIDERS.aws.regions.map((r) => r.code)).toEqual([
      'eu-central-1',
      'eu-west-1',
      'us-east-1',
    ]);
    expect(HOST_PROVIDERS.hetzner.regions.map((r) => r.code)).toEqual([
      'fsn1',
      'nbg1',
      'hel1',
      'ash',
    ]);
    expect(HOST_PROVIDERS.digitalocean.regions.map((r) => r.code)).toEqual([
      'fra1',
      'ams3',
      'nyc3',
    ]);
    expect(HOST_PROVIDERS.home.regions).toEqual([{ code: 'home', label: 'Home' }]);
  });
  it('knows which DNS providers can proxy', () => {
    expect(DNS_PROVIDERS.cloudflare.supportsProxy).toBe(true);
    expect(DNS_PROVIDERS.route53.supportsProxy).toBe(false);
    expect(DNS_PROVIDERS['hetzner-dns'].supportsProxy).toBe(false);
  });
});
