import { describe, expect, it } from 'vitest';
import { formFromRequest, sourceFor } from './traceForm';

describe('formFromRequest', () => {
  it('starts empty without a request', () => {
    expect(formFromRequest(null)).toEqual({ choice: 'internet', target: '', laptopIp: null });
  });

  it('mirrors a service request', () => {
    const form = formFromRequest({
      source: { kind: 'service', nodeId: 'n1' },
      target: 'postgres://postgres:5432',
    });
    expect(form).toEqual({
      choice: 'service:n1',
      target: 'postgres://postgres:5432',
      laptopIp: null,
    });
    expect(sourceFor(form.choice, '1.2.3.4')).toEqual({ kind: 'service', nodeId: 'n1' });
  });

  it('carries the laptop address', () => {
    const form = formFromRequest({
      source: { kind: 'laptop', ip: '198.51.100.7' },
      target: 'ssh root@203.0.113.2',
    });
    expect(form.choice).toBe('laptop');
    expect(form.laptopIp).toBe('198.51.100.7');
  });
});
