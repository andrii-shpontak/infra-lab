import { describe, expect, it } from 'vitest';
import { app } from '../testing';
import { builtinVariables } from './builtins';

describe('builtinVariables', () => {
  it('provides HOST and PORT', () => {
    expect(builtinVariables(app('api'))).toEqual([
      { key: 'HOST', value: 'api', secret: false },
      { key: 'PORT', value: '3000', secret: false },
    ]);
  });
  it('omits PORT when the node does not listen', () => {
    const node = app('worker');
    node.listen = [];
    expect(builtinVariables(node)).toEqual([{ key: 'HOST', value: 'worker', secret: false }]);
  });
  it('uses the first listen port', () => {
    const node = app('api');
    node.listen = [
      { address: '0.0.0.0', port: 8080, protocol: 'http' },
      { address: '0.0.0.0', port: 9090, protocol: 'http' },
    ];
    expect(builtinVariables(node)[1]?.value).toBe('8080');
  });
});
