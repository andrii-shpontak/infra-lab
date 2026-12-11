import { describe, expect, it } from 'vitest';
import { findingsOf, first, graphWithHosts } from '../../testing';
import { noFirewall } from './no-firewall';

describe('no-firewall', () => {
  it('flags a public Hetzner server with neither firewall', () => {
    const { graph } = graphWithHosts('hetzner');
    expect(findingsOf(noFirewall, graph)).toMatchObject([
      {
        severity: 'warning',
        message: 'hetzner has a public IP and no firewall at all.',
        docsUrl: 'https://docs.hetzner.com/cloud/firewalls/overview/',
      },
    ]);
  });

  it('stays quiet when the cloud firewall or ufw is on, or the server is not public', () => {
    const { graph, hosts } = graphWithHosts('hetzner', 'aws', 'home');
    first(hosts).hostFirewall.enabled = true;
    expect(findingsOf(noFirewall, graph)).toEqual([]);
    first(hosts).hostFirewall.enabled = false;
    first(hosts).cloudFirewall.enabled = true;
    expect(findingsOf(noFirewall, graph)).toEqual([]);
  });

  it('flags an AWS server whose security group is switched off', () => {
    const { graph, hosts } = graphWithHosts('aws');
    first(hosts).cloudFirewall.enabled = false;
    expect(findingsOf(noFirewall, graph)).toHaveLength(1);
  });
});
