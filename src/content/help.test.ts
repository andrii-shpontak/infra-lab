import { describe, expect, it } from 'vitest';
import { HELP } from './help';

describe('HELP', () => {
  it.each([
    'cloudflareSsl',
    'cloudflareWaf',
    'cloudflareCache',
    'cloudflareTunnel',
    'awsVpc',
    'awsSubnets',
    'awsNat',
    'awsSecurityGroups',
    'awsAlb',
    'awsRds',
    'k8sPod',
    'k8sService',
    'k8sIngress',
    'k8sNetworkPolicy',
    'k8sHpa',
    'k8sNamespaces',
    'k8sProbes',
    'composeToK8s',
  ] as const)('%s explains itself and links to the official docs', (topic) => {
    const entry = HELP[topic];
    expect(entry.title).not.toBe('');
    expect(entry.body.length).toBeGreaterThan(80);
    expect(entry.docsUrl).toMatch(
      /^https:\/\/(developers\.cloudflare\.com|docs\.aws\.amazon\.com|kubernetes\.io)\//,
    );
  });
});
