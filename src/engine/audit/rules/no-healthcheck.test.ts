import { describe, expect, it } from 'vitest';
import { app, deploy, findingsOf, first, graphWithHosts, pub } from '../../testing';
import { noHealthcheck } from './no-healthcheck';

describe('no-healthcheck', () => {
  it('flags an internet-facing app without a healthcheck', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    deploy(graph, app('api'), first(hosts), [pub(3000)]);
    expect(findingsOf(noHealthcheck, graph)).toMatchObject([
      {
        severity: 'tip',
        message: 'api has no healthcheck: if it hangs, traffic keeps flowing to it.',
      },
    ]);
  });

  it('stays quiet with a healthcheck, or when the app is not reachable from the internet', () => {
    const { graph, hosts } = graphWithHosts('hetzner');
    const api = app('api');
    api.healthcheck = { path: '/health', intervalSec: 30 };
    deploy(graph, api, first(hosts), [pub(3000)]);
    deploy(graph, app('worker'), first(hosts));
    expect(findingsOf(noHealthcheck, graph)).toEqual([]);
  });
});
