import type { GeneratedFile, LineSpan } from '../../engine';
import type { Selection } from '../../store/labStore';

export interface TreeFolder {
  kind: 'folder';
  name: string;
  path: string;
  children: TreeEntry[];
}

export interface TreeFile {
  kind: 'file';
  name: string;
  path: string;
}

export type TreeEntry = TreeFolder | TreeFile;

/** Folders first, then files, each alphabetical, the way file explorers list them. */
export function buildTree(files: readonly Pick<GeneratedFile, 'path'>[]): TreeEntry[] {
  const root: TreeFolder = { kind: 'folder', name: '', path: '', children: [] };
  for (const { path } of files) {
    const parts = path.split('/');
    let folder = root;
    parts.slice(0, -1).forEach((part, depth) => {
      const folderPath = parts.slice(0, depth + 1).join('/');
      let next = folder.children.find(
        (entry): entry is TreeFolder => entry.kind === 'folder' && entry.path === folderPath,
      );
      if (next === undefined) {
        next = { kind: 'folder', name: part, path: folderPath, children: [] };
        folder.children.push(next);
      }
      folder = next;
    });
    folder.children.push({ kind: 'file', name: parts[parts.length - 1] ?? path, path });
  }
  const sortLevel = (entries: TreeEntry[]): void => {
    entries.sort((a, b) =>
      a.kind !== b.kind ? (a.kind === 'folder' ? -1 : 1) : a.name.localeCompare(b.name),
    );
    for (const entry of entries) if (entry.kind === 'folder') sortLevel(entry.children);
  };
  sortLevel(root.children);
  return root.children;
}

/** Spans of the selected service or server in one file. */
export function spansOf(file: GeneratedFile, selection: Selection | null): LineSpan[] {
  if (selection === null) return [];
  return file.spans.filter(
    (span) => span.at.type === selection.type && span.at.id === selection.id,
  );
}

/** The narrowest span containing `line`, so a route inside a block wins over the block. */
export function spanAtLine(file: GeneratedFile, line: number): LineSpan | undefined {
  let best: LineSpan | undefined;
  for (const span of file.spans) {
    if (line < span.from || line > span.to) continue;
    if (best === undefined || span.to - span.from < best.to - best.from) best = span;
  }
  return best;
}

export const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** The compose file explains a service best, then the proxy config that routes to it, then its secrets. */
export function rank(file: Pick<GeneratedFile, 'path'>): number {
  const name = baseName(file.path);
  if (name === 'docker-compose.yml') return 0;
  if (name === 'docker-compose.local.yml') return 1;
  if (name === '.env' || /^readme(\.|$)/i.test(name)) return 3;
  return 2;
}

/**
 * Which file the viewer should show after the selection changed: the current one when it already
 * highlights the selection, else the best file that does, else `null` to stay where we are.
 */
export function fileForSelection(
  files: readonly GeneratedFile[],
  currentPath: string | null,
  selection: Selection | null,
): string | null {
  if (selection === null) return null;
  const matching = files.filter((file) => spansOf(file, selection).length > 0);
  if (matching.some((file) => file.path === currentPath)) return currentPath;
  const best = matching.reduce<GeneratedFile | undefined>(
    (winner, file) => (winner === undefined || rank(file) < rank(winner) ? file : winner),
    undefined,
  );
  return best?.path ?? null;
}

/** What the viewer opens first: the first compose file, else whatever comes first. */
export function defaultFilePath(files: readonly GeneratedFile[]): string | null {
  const compose = files.find((file) => baseName(file.path) === 'docker-compose.yml');
  return (compose ?? files[0])?.path ?? null;
}

/** Hides every value of a `.env` file; the keys and comments stay readable. */
export function maskDotenv(content: string, mask: string): string {
  return content
    .split('\n')
    .map((line) => {
      const eq = line.indexOf('=');
      return line.startsWith('#') || eq === -1 ? line : `${line.slice(0, eq + 1)}${mask}`;
    })
    .join('\n');
}
