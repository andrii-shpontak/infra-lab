import { describe, expect, it } from 'vitest';
import { app, deploy, findingsOf, first, graphWithHosts, pub } from '../../testing';
import { deadPublish } from './dead-publish';

describe('dead-publish', () => {
  it('flags a container port nothing listens on', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    deploy(graph, app('api'), first(hosts), [pub(8080)]);
    expect(findingsOf(deadPublish, graph).map((f) => f.message)).toEqual([
      'api publishes 0.0.0.0:8080 → 8080, but it listens on 3000.',
    ]);
  });

  it('flags a service that listens on 127.0.0.1 only', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    const api = app('api');
    api.listen = [{ address: '127.0.0.1', port: 3000, protocol: 'http' }];
    deploy(graph, api, first(hosts), [pub(8080, 3000)]);
    expect(findingsOf(deadPublish, graph)[0]?.message).toContain(
      'it listens on 127.0.0.1:3000 only',
    );
  });

  it('flags a host address the server cannot bind', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    deploy(graph, app('api'), first(hosts), [pub(8080, 3000, '10.9.9.9')]);
    expect(findingsOf(deadPublish, graph)[0]?.message).toContain(
      "api publishes 10.9.9.9:8080 → 3000, but Docker can't start the container: Error starting userland proxy",
    );
  });

  it('stays quiet on a working publication', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    deploy(graph, app('api'), first(hosts), [pub(8080, 3000)]);
    expect(findingsOf(deadPublish, graph)).toEqual([]);
  });
});
