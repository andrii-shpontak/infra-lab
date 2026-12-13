import {
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Eye,
  EyeOff,
  File,
  FileCode,
  FileText,
  FileTerminal,
  Folder,
  KeyRound,
  TriangleAlert,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { FileLanguage, GeneratedFile, GeneratorNote } from '../../engine';
import { labStore, useLab } from '../../store';
import { buttonClass } from '../dialogs';
import { HelpTip } from '../HelpTip';
import {
  buildTree,
  defaultFilePath,
  fileForSelection,
  maskDotenv,
  spanAtLine,
  spansOf,
  type TreeEntry,
} from './files';
import { useGenerated } from './generated';
import { tokenizeFile, type TokenKind } from './highlight';
import { downloadZip } from './zip';

const MASK = '••••••••';

const TOKEN_CLASS: Record<TokenKind, string> = {
  plain: 'text-white/80',
  comment: 'text-white/35 italic',
  key: 'text-violet-300',
  string: 'text-emerald-300',
  interpolation: 'text-sky-300',
  keyword: 'text-pink-300',
  number: 'text-amber-300',
  literal: 'text-orange-300',
};

function FileIcon({ language, path }: { language: FileLanguage; path: string }) {
  const className = 'size-3.5 shrink-0 text-white/45';
  if (path.endsWith('.env')) return <KeyRound className={className} />;
  switch (language) {
    case 'yaml':
    case 'terraform':
      return <FileCode className={className} />;
    case 'shell':
      return <FileTerminal className={className} />;
    case 'markdown':
      return <FileText className={className} />;
    case 'caddyfile':
    case 'nginx':
    case 'dotenv':
      return <File className={className} />;
  }
}

function Tree({
  entries,
  depth,
  files,
  currentPath,
  onOpen,
}: {
  entries: TreeEntry[];
  depth: number;
  files: ReadonlyMap<string, GeneratedFile>;
  currentPath: string;
  onOpen: (path: string) => void;
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  return (
    <ul>
      {entries.map((entry) => {
        const indent = { paddingLeft: `${String(depth * 12 + 8)}px` };
        if (entry.kind === 'file') {
          const file = files.get(entry.path);
          return (
            <li key={entry.path}>
              <button
                type="button"
                aria-current={entry.path === currentPath}
                title={entry.path}
                aria-label={entry.path}
                style={indent}
                className={`flex w-full items-center gap-1.5 py-1 pr-2 text-left text-xs ${
                  entry.path === currentPath
                    ? 'bg-violet-500/20 text-white'
                    : 'text-white/70 hover:bg-white/5'
                }`}
                onClick={() => {
                  onOpen(entry.path);
                }}
              >
                {file && <FileIcon language={file.language} path={file.path} />}
                <span className="truncate">{entry.name}</span>
              </button>
            </li>
          );
        }
        const closed = collapsed.has(entry.path);
        return (
          <li key={entry.path}>
            <button
              type="button"
              aria-expanded={!closed}
              style={indent}
              className="flex w-full items-center gap-1 py-1 pr-2 text-left text-xs text-white/60 hover:bg-white/5"
              onClick={() => {
                const next = new Set(collapsed);
                if (closed) next.delete(entry.path);
                else next.add(entry.path);
                setCollapsed(next);
              }}
            >
              {closed ? (
                <ChevronRight className="size-3.5 shrink-0" />
              ) : (
                <ChevronDown className="size-3.5 shrink-0" />
              )}
              <Folder className="size-3.5 shrink-0 text-white/45" />
              <span className="truncate">{entry.name}</span>
            </button>
            {!closed && (
              <Tree
                entries={entry.children}
                depth={depth + 1}
                files={files}
                currentPath={currentPath}
                onOpen={onOpen}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Notes({ notes }: { notes: readonly GeneratorNote[] }) {
  const [open, setOpen] = useState(false);
  if (notes.length === 0) return null;
  return (
    <section className="border-b border-white/10">
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 px-2 py-2 text-left text-xs font-medium text-amber-300/90 hover:bg-white/5"
        onClick={() => {
          setOpen(!open);
        }}
      >
        {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        <TriangleAlert className="size-3.5" />
        Generator notes ({notes.length})
      </button>
      {open && (
        <ul className="max-h-60 space-y-2 overflow-y-auto px-3 pb-3">
          {notes.map((note, index) => (
            <li key={index} className="text-xs leading-relaxed text-white/60">
              {note.at ? (
                <button
                  type="button"
                  className="text-left hover:text-white"
                  onClick={() => {
                    if (note.at) labStore.getState().select({ type: note.at.type, id: note.at.id });
                  }}
                >
                  {note.message}
                </button>
              ) : (
                note.message
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Viewer({ file }: { file: GeneratedFile }) {
  const selection = useLab((s) => s.selection);
  const [revealed, setRevealed] = useState(false);
  const firstHighlighted = useRef<HTMLDivElement>(null);
  const secret = file.language === 'dotenv';
  const text = secret && !revealed ? maskDotenv(file.content, MASK) : file.content;
  const lines = useMemo(() => text.replace(/\n$/, '').split('\n'), [text]);
  const tokens = useMemo(() => tokenizeFile(lines, file.language), [lines, file.language]);
  const highlighted = spansOf(file, selection);
  const firstSpanLine = highlighted.reduce(
    (lowest, span) => Math.min(lowest, span.from),
    Number.POSITIVE_INFINITY,
  );

  useEffect(() => {
    firstHighlighted.current?.scrollIntoView({ block: 'center' });
  }, [file.path, firstSpanLine]);

  const copy = (): void => {
    navigator.clipboard.writeText(file.content).then(
      () => {
        labStore.getState().showToast('info', `Copied ${file.path}`);
      },
      () => {
        labStore
          .getState()
          .showToast('error', 'Copy failed: the browser blocked clipboard access.');
      },
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-white/10 px-3 py-2">
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-white/70">{file.path}</span>
        {secret && (
          <button
            type="button"
            className={`${buttonClass} flex items-center gap-1.5 !px-2 !py-1 !text-xs`}
            onClick={() => {
              setRevealed(!revealed);
            }}
          >
            {revealed ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
            {revealed ? 'Hide' : 'Reveal'}
          </button>
        )}
        <button
          type="button"
          className={`${buttonClass} flex items-center gap-1.5 !px-2 !py-1 !text-xs`}
          onClick={copy}
        >
          <Copy className="size-3.5" />
          Copy
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto bg-[#0b0b12] py-2 font-mono text-xs leading-5">
        <div className="min-w-max">
          {lines.map((_, index) => {
            const number = index + 1;
            const inSpan = highlighted.some((span) => number >= span.from && number <= span.to);
            const clickable = spanAtLine(file, number) !== undefined;
            return (
              <div
                key={number}
                ref={number === firstSpanLine ? firstHighlighted : undefined}
                data-highlighted={inSpan}
                className={`flex border-l-2 ${
                  inSpan ? 'border-violet-400 bg-violet-500/15' : 'border-transparent'
                } ${clickable ? 'cursor-pointer hover:bg-white/5' : ''}`}
                onClick={() => {
                  const span = spanAtLine(file, number);
                  if (span) labStore.getState().select({ type: span.at.type, id: span.at.id });
                }}
              >
                <span className="w-12 shrink-0 select-none pr-3 text-right text-white/25">
                  {number}
                </span>
                <span className="whitespace-pre pr-4">
                  {(tokens[index] ?? []).map((token, tokenIndex) => (
                    <span key={tokenIndex} className={TOKEN_CLASS[token.kind]}>
                      {token.text}
                    </span>
                  ))}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function ConfigView() {
  const generated = useGenerated();
  const project = useLab((s) => s.project);
  const selection = useLab((s) => s.selection);
  const files = useMemo(() => generated?.files ?? [], [generated]);
  const byPath = useMemo(() => new Map(files.map((file) => [file.path, file])), [files]);
  const tree = useMemo(() => buildTree(files), [files]);
  const [path, setPath] = useState<string | null>(() => fileForSelection(files, null, selection));
  const [seenSelection, setSeenSelection] = useState(selection);

  // Selecting something elsewhere (canvas, inspector, notes) moves the viewer to a file that shows it.
  if (seenSelection !== selection) {
    setSeenSelection(selection);
    const next = fileForSelection(files, path, selection);
    if (next !== null && next !== path) setPath(next);
  }

  const currentPath = path !== null && byPath.has(path) ? path : defaultFilePath(files);
  const current = currentPath === null ? undefined : byPath.get(currentPath);

  return (
    <div className="flex h-full min-h-0 bg-[#0e0e16] max-md:flex-col">
      <aside className="flex w-72 shrink-0 flex-col border-r border-white/10 bg-[#11111a] max-md:max-h-[40%] max-md:w-full max-md:border-b max-md:border-r-0">
        <div className="flex items-center gap-2 border-b border-white/10 px-3 py-2">
          <h2 className="flex flex-1 items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-white/40">
            Files
            <HelpTip topic="configView" />
          </h2>
          <button
            type="button"
            disabled={!project || files.length === 0}
            className={`${buttonClass} flex items-center gap-1.5 !px-2 !py-1 !text-xs`}
            onClick={() => {
              if (project) downloadZip(project.name, files);
            }}
          >
            <Download className="size-3.5" />
            Download ZIP
          </button>
        </div>
        <Notes notes={generated?.notes ?? []} />
        <nav aria-label="Generated files" className="min-h-0 flex-1 overflow-y-auto py-1">
          <Tree
            entries={tree}
            depth={0}
            files={byPath}
            currentPath={currentPath ?? ''}
            onOpen={setPath}
          />
        </nav>
      </aside>
      {current ? (
        <Viewer key={current.path} file={current} />
      ) : (
        <p className="p-6 text-sm text-white/50">Open a project to see its generated files.</p>
      )}
    </div>
  );
}
