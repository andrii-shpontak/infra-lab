import { describe, expect, it } from 'vitest';
import { HOP_LAYERS } from './hopLayers';

describe('HOP_LAYERS', () => {
  it('labels the Cloudflare and AWS layers', () => {
    expect(HOP_LAYERS.cdn.label).toBe('cloudflare edge');
    expect(HOP_LAYERS['load-balancer'].label).toBe('load balancer');
    expect(HOP_LAYERS.tunnel.label).toBe('tunnel');
  });

  it('gives every layer a distinct label and an explanation', () => {
    const layers = Object.values(HOP_LAYERS);
    expect(new Set(layers.map((layer) => layer.label)).size).toBe(layers.length);
    for (const layer of layers) expect(layer.explanation.length).toBeGreaterThan(10);
  });
});
