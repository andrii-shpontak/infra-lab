import { describe, expect, it } from 'vitest';
import { allowIn, app, deploy, findingsOf, first, graphWithHosts, pub } from '../../testing';
import { dockerBypassesUfw } from './docker-bypasses-ufw';

describe('docker-bypasses-ufw', () => {
  it('flags a published port that ufw does not allow but is reachable', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    const host = first(hosts);
    host.hostFirewall.enabled = true;
    deploy(graph, app('api'), host, [pub(8080, 3000)]);
    expect(findingsOf(dockerBypassesUfw, graph).map((f) => f.message)).toEqual([
      "ufw on hetzner doesn't allow 8080/tcp, yet api is reachable there: Docker's rules bypass ufw.",
    ]);
  });

  it('stays quiet when ufw allows the port, is off, or the cloud firewall closes it', () => {
    const { graph, hosts } = graphWithHosts('aws');
    const host = first(hosts);
    deploy(graph, app('api'), host, [pub(8080, 3000)]);
    expect(findingsOf(dockerBypassesUfw, graph)).toEqual([]);
    host.hostFirewall.enabled = true;
    expect(findingsOf(dockerBypassesUfw, graph)).toEqual([]);
    allowIn(host, 8080);
    expect(findingsOf(dockerBypassesUfw, graph)).toHaveLength(1);
    allowIn(host, 8080, '0.0.0.0/0', 'ufw');
    expect(findingsOf(dockerBypassesUfw, graph)).toEqual([]);
  });
});
