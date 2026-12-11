import { describe, expect, it } from 'vitest';
import { findingsOf, first, graphWithHosts } from '../../testing';
import { sshOpenToWorld } from './ssh-open-to-world';

describe('ssh-open-to-world', () => {
  it('flags a server whose SSH port is open to everyone', () => {
    const { graph, hosts } = graphWithHosts('aws');
    const [finding] = findingsOf(sshOpenToWorld, graph);
    expect(finding).toMatchObject({
      severity: 'warning',
      message: 'SSH on ec2 is open to the whole internet.',
      trace: { target: `ssh root@${first(hosts).publicIp ?? ''}` },
    });
  });

  it('stays quiet once SSH is limited to one address', () => {
    const { graph, hosts } = graphWithHosts('aws');
    const rule = first(first(hosts).cloudFirewall.inbound.slice(0, 1));
    rule.source = '192.0.2.10/32';
    expect(findingsOf(sshOpenToWorld, graph)).toEqual([]);
  });

  it('ignores a server without a public IP', () => {
    const { graph } = graphWithHosts('home');
    expect(findingsOf(sshOpenToWorld, graph)).toEqual([]);
  });
});
