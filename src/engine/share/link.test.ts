import { deflateSync, strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { createCounterRandom } from '../counterRandom';
import { createEmptyProject, createNode } from '../graph/factories';
import type { LabProject } from '../model/types';
import { decodeShareHash, encodeShareHash, SHARE_PREFIX, stripSecrets } from './link';

function projectWithSecret(): LabProject {
  const random = createCounterRandom();
  const project = createEmptyProject('Shared "demo" ünïcode', random, new Date('2026-01-01'));
  const environmentId = project.graph.environments[0]?.id ?? '';
  const node = createNode(
    { kind: 'database', engine: 'postgres' },
    project.graph,
    random,
    environmentId,
  );
  node.variables.push(
    { key: 'API_TOKEN', value: 'super-secret', secret: true },
    { key: 'LOG_LEVEL', value: 'debug', secret: false },
  );
  project.graph.nodes.push(node);
  return project;
}

function encoded(project: LabProject): { hash: string; strippedSecrets: number } {
  const result = encodeShareHash(project);
  if (!result.ok) throw new Error(result.error);
  return result;
}

describe('share link', () => {
  it('round-trips a project through the hash', () => {
    const project = projectWithSecret();
    const { hash } = encoded(project);
    expect(hash.startsWith(SHARE_PREFIX)).toBe(true);
    expect(hash).toMatch(/^#p=[A-Za-z0-9_-]+$/);
    const decoded = decodeShareHash(hash);
    if (!decoded.ok) throw new Error(decoded.error);
    expect(decoded.project).toEqual(stripSecrets(project).project);
    expect(decoded.project.name).toBe(project.name);
  });

  it('strips secret values but keeps the variables, and reports how many', () => {
    const project = projectWithSecret();
    const { hash, strippedSecrets } = encoded(project);
    // The postgres node brings its own generated password besides API_TOKEN.
    expect(strippedSecrets).toBe(2);
    const decoded = decodeShareHash(hash);
    if (!decoded.ok) throw new Error(decoded.error);
    const variables = decoded.project.graph.nodes.flatMap((node) => node.variables);
    expect(variables.find((v) => v.key === 'API_TOKEN')).toEqual({
      key: 'API_TOKEN',
      value: '',
      secret: true,
    });
    expect(variables.find((v) => v.key === 'LOG_LEVEL')?.value).toBe('debug');
    expect(decoded.emptySecrets).toBe(2);
    expect(hash).not.toContain('super-secret');
    expect(JSON.stringify(decoded.project)).not.toContain('super-secret');
  });

  it('does not touch the original project when stripping', () => {
    const project = projectWithSecret();
    stripSecrets(project);
    expect(
      project.graph.nodes.flatMap((n) => n.variables).some((v) => v.value === 'super-secret'),
    ).toBe(true);
  });

  it('refuses a project whose link would be too long', () => {
    const result = encodeShareHash(projectWithSecret(), 20);
    expect(result).toEqual({
      ok: false,
      error: 'This project is too large for a link, use Export instead.',
    });
  });

  it.each([
    ['empty payload', '#p='],
    ['another hash', '#section'],
    ['no prefix', 'abcdef'],
    ['not base64url', '#p=%%%not base64%%%'],
    ['impossible base64 length', '#p=A'],
    ['valid base64, not deflate', '#p=aGVsbG8gd29ybGQ'],
  ])('rejects a malformed hash without throwing: %s', (_name, hash) => {
    const decoded = decodeShareHash(hash);
    expect(decoded.ok).toBe(false);
  });

  it('rejects deflated data that is not a project', () => {
    const payload = btoa(String.fromCharCode(...deflateSync(strToU8('{"hello":1}'))))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '');
    const decoded = decodeShareHash(`#p=${payload}`);
    expect(decoded.ok).toBe(false);
  });

  it('rejects an oversized payload before decoding it', () => {
    const decoded = decodeShareHash(`#p=${'A'.repeat(100)}`, 50);
    expect(decoded).toEqual({
      ok: false,
      error: 'This link is too large to open, ask for an exported file.',
    });
  });

  it('opens a link made before schema v7 and fills in the new fields', () => {
    const legacy = JSON.parse(JSON.stringify(projectWithSecret())) as Record<string, unknown>;
    legacy['schemaVersion'] = 6;
    const graph = legacy['graph'] as { nodes: Record<string, unknown>[] };
    for (const node of graph.nodes) delete node['backup'];
    const payload = btoa(String.fromCharCode(...deflateSync(strToU8(JSON.stringify(legacy)))))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '');
    const decoded = decodeShareHash(`#p=${payload}`);
    if (!decoded.ok) throw new Error(decoded.error);
    expect(decoded.project.schemaVersion).toBe(7);
    expect(decoded.project.graph.nodes[0]).toMatchObject({ backup: null });
  });
});
