import { deflateSync, Inflate, strFromU8, strToU8 } from 'fflate';
import { parseProject } from '../model/schema';
import type { LabProject } from '../model/types';

export const SHARE_PREFIX = '#p=';

/** Longest encoded payload that still makes a link browsers, chats and servers handle. */
export const MAX_LINK_PAYLOAD = 64 * 1024;

/** Cap on what a link may inflate to, so a tiny hostile payload cannot exhaust memory. */
const MAX_INFLATED_BYTES = 16 * 1024 * 1024;

export type ShareEncoded =
  { ok: true; hash: string; strippedSecrets: number } | { ok: false; error: string };

export type ShareDecoded =
  { ok: true; project: LabProject; emptySecrets: number } | { ok: false; error: string };

export const isShareHash = (hash: string): boolean => hash.startsWith(SHARE_PREFIX);

/** Secret values are blanked; the variables stay so the shared project keeps its shape. */
export function stripSecrets(project: LabProject): { project: LabProject; stripped: number } {
  let stripped = 0;
  const nodes = project.graph.nodes.map((node) => ({
    ...node,
    variables: node.variables.map((variable) => {
      if (!variable.secret || variable.value === '') return variable;
      stripped += 1;
      return { ...variable, value: '' };
    }),
  }));
  return { project: { ...project, graph: { ...project.graph, nodes } }, stripped };
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null;
  const padded = text
    .replaceAll('-', '+')
    .replaceAll('_', '/')
    .padEnd(Math.ceil(text.length / 4) * 4, '=');
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

function inflateCapped(bytes: Uint8Array): Uint8Array {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const inflater = new Inflate((chunk) => {
    size += chunk.length;
    if (size > MAX_INFLATED_BYTES) throw new Error('too large');
    chunks.push(chunk);
  });
  inflater.push(bytes, true);
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

export function encodeShareHash(project: LabProject, limit = MAX_LINK_PAYLOAD): ShareEncoded {
  const { project: clean, stripped } = stripSecrets(project);
  const payload = toBase64Url(deflateSync(strToU8(JSON.stringify(clean)), { level: 9 }));
  if (payload.length > limit) {
    return { ok: false, error: 'This project is too large for a link, use Export instead.' };
  }
  return { ok: true, hash: `${SHARE_PREFIX}${payload}`, strippedSecrets: stripped };
}

const BAD_LINK = "This link doesn't contain a project Infra Lab can open.";

export function decodeShareHash(hash: string, limit = MAX_LINK_PAYLOAD): ShareDecoded {
  if (!isShareHash(hash)) return { ok: false, error: BAD_LINK };
  const payload = hash.slice(SHARE_PREFIX.length);
  if (payload.length > limit) {
    return { ok: false, error: 'This link is too large to open, ask for an exported file.' };
  }
  let json: unknown;
  try {
    const bytes = fromBase64Url(payload);
    if (bytes === null) return { ok: false, error: BAD_LINK };
    json = JSON.parse(strFromU8(inflateCapped(bytes)));
  } catch {
    return { ok: false, error: BAD_LINK };
  }
  const parsed = parseProject(json);
  if (!parsed.ok) return { ok: false, error: `${BAD_LINK} ${parsed.error}` };
  const emptySecrets = parsed.project.graph.nodes.reduce(
    (count, node) =>
      count + node.variables.filter((variable) => variable.secret && variable.value === '').length,
    0,
  );
  return { ok: true, project: parsed.project, emptySecrets };
}
