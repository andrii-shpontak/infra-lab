import { describe, expect, it } from 'vitest';
import type { ScopedFinding } from '../../engine';
import { scopeFindings } from './auditScope';

const finding = (environmentId: string | null, message: string): ScopedFinding => ({
  ruleId: 'r',
  severity: 'warning',
  message,
  fix: '',
  docsUrl: '',
  at: [],
  trace: null,
  environmentId,
});

const all = [finding('p', 'prod'), finding('s', 'stage'), finding(null, 'shared')];

describe('scopeFindings', () => {
  it('keeps the active environment and shared findings, counting the rest', () => {
    const { visible, hidden } = scopeFindings(all, 's', false);
    expect(visible.map((f) => f.message)).toEqual(['stage', 'shared']);
    expect(hidden).toBe(1);
  });

  it('shows everything on request', () => {
    expect(scopeFindings(all, 's', true)).toEqual({ visible: all, hidden: 0 });
  });
});
