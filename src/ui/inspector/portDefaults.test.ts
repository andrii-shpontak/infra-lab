import { describe, expect, it } from 'vitest';
import { defaultCustomRulePort, defaultPublish, descriptionAfterPortsEdit } from './portDefaults';

const pub = (hostPort: number, containerPort = hostPort, hostAddress = '0.0.0.0') => ({
  hostAddress,
  hostPort,
  containerPort,
  protocol: 'tcp' as const,
});

describe('defaultPublish', () => {
  it('uses the first listen port', () => {
    expect(defaultPublish([80, 443], [], [])).toEqual(pub(80));
  });

  it('skips listen ports that are already published', () => {
    const own = [pub(80)];
    expect(defaultPublish([80, 443], own, own)).toEqual(pub(443));
  });

  it('skips a listen port whose host port another service holds', () => {
    expect(defaultPublish([80, 443], [], [pub(80, 3000)])).toEqual(pub(443));
  });

  it('ignores publications on other addresses', () => {
    const own = [pub(80, 80, '127.0.0.1')];
    expect(defaultPublish([80], own, own)).toEqual(pub(80));
  });

  it('falls forward to the next free host port when every listen port is taken', () => {
    const own = [pub(80), pub(81, 80)];
    expect(defaultPublish([80], own, own)).toEqual(pub(82, 80));
  });

  it('defaults to port 80 without listen ports', () => {
    expect(defaultPublish([], [], [])).toEqual(pub(80));
  });
});

describe('defaultCustomRulePort', () => {
  const rule = (from: number, to = from) => ({
    ports: { from, to },
    protocol: 'tcp' as const,
  });

  it('picks the first published port that is not allowed', () => {
    const published = [pub(80), pub(3000)];
    expect(defaultCustomRulePort(published, [rule(80)])).toEqual({ port: 3000, protocol: 'tcp' });
  });

  it('counts ranges as allowed', () => {
    expect(defaultCustomRulePort([pub(8001)], [rule(8000, 8100)]).port).toBe(8080);
  });

  it('falls back to 8080', () => {
    expect(defaultCustomRulePort([], [])).toEqual({ port: 8080, protocol: 'tcp' });
  });
});

describe('descriptionAfterPortsEdit', () => {
  it('clears a preset name that no longer matches', () => {
    expect(descriptionAfterPortsEdit('SSH', { from: 2222, to: 2222 })).toBe('');
    expect(descriptionAfterPortsEdit('HTTP', { from: 80, to: 90 })).toBe('');
  });

  it('keeps a matching preset and custom text', () => {
    expect(descriptionAfterPortsEdit('SSH', { from: 22, to: 22 })).toBe('SSH');
    expect(descriptionAfterPortsEdit('my api', { from: 1, to: 2 })).toBe('my api');
  });
});
