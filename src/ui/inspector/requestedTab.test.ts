import { beforeEach, describe, expect, it } from 'vitest';
import { consumeRequestedTab, requestInspectorTab, useRequestedTab } from './requestedTab';

const current = () => useRequestedTab.getState().request;

describe('requested inspector tab', () => {
  beforeEach(() => {
    useRequestedTab.setState({ request: null });
  });

  it('is marked consumed but keeps its seq, so the open shell is not remounted', () => {
    requestInspectorTab('postgres', 'sql');
    const first = current();
    expect(first?.consumed).toBe(false);
    consumeRequestedTab(first?.seq ?? -1);
    expect(current()).toEqual({ ...first, consumed: true });
  });

  it('ignores a stale seq', () => {
    requestInspectorTab('postgres', 'sql');
    const stale = current()?.seq ?? -1;
    requestInspectorTab('postgres', 'sql');
    consumeRequestedTab(stale);
    expect(current()?.consumed).toBe(false);
  });

  it('a new request after a consumed one is open again', () => {
    requestInspectorTab('postgres', 'sql');
    consumeRequestedTab(current()?.seq ?? -1);
    requestInspectorTab('postgres', 'sql');
    expect(current()?.consumed).toBe(false);
  });
});
