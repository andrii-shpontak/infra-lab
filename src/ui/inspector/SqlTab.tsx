import { Play, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { SQL_EXAMPLES } from '../../engine/sql/examples';
import { labStore } from '../../store';
import { inputClass } from '../fields';
import { resetDatabase, runSql, type SqlRun, type StatementResult } from '../sql/database';

const buttonClass =
  'flex items-center gap-1.5 rounded-md border border-white/10 px-2.5 py-1 text-xs text-white/80 hover:bg-white/5 disabled:opacity-40';

const statementText = (sql: string): string =>
  sql
    .replace(/--[^\n]*/g, '')
    .replace(/\s+/g, ' ')
    .trim();

function ResultTable({ result }: { result: StatementResult }) {
  return (
    <div className="space-y-1">
      <p className="truncate font-mono text-[11px] text-white/40" title={result.sql}>
        {statementText(result.sql)}
      </p>
      {result.columns.length === 0 ? (
        <p className="font-mono text-xs text-emerald-300">
          {result.command ?? 'OK'}
          {result.affectedRows !== null && result.affectedRows > 0
            ? ` (${String(result.affectedRows)} ${result.affectedRows === 1 ? 'row' : 'rows'})`
            : ''}
        </p>
      ) : (
        <div className="overflow-x-auto rounded border border-white/10">
          <table className="min-w-full font-mono text-xs">
            <thead className="bg-white/5 text-left text-white/60">
              <tr>
                {result.columns.map((name, index) => (
                  <th key={`${name}:${String(index)}`} className="px-2 py-1 font-medium">
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.rows.map((row, rowIndex) => (
                <tr key={rowIndex} className="border-t border-white/5">
                  {row.map((value, index) => (
                    <td
                      key={index}
                      className={`px-2 py-1 ${value === null ? 'text-white/30' : 'text-white/85'}`}
                    >
                      {value ?? 'NULL'}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="border-t border-white/5 px-2 py-1 text-[11px] text-white/40">
            {result.rows.length} {result.rows.length === 1 ? 'row' : 'rows'}
          </p>
        </div>
      )}
    </div>
  );
}

export function SqlTab({ nodeId }: { nodeId: string }) {
  const [exampleId, setExampleId] = useState('');
  const [sql, setSql] = useState('SELECT version();');
  const [run, setRun] = useState<SqlRun | null>(null);
  const [busy, setBusy] = useState(false);
  const example = SQL_EXAMPLES.find((candidate) => candidate.id === exampleId);

  const execute = (): void => {
    if (busy) return;
    setBusy(true);
    void runSql(nodeId, sql)
      .then(setRun)
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <div className="space-y-3">
      <p className="text-xs leading-relaxed text-white/55">
        A real PostgreSQL running in your browser (PGlite). Each Postgres service has its own
        in-memory database; it lives until you reload the page.
      </p>
      <select
        aria-label="Example"
        className={inputClass}
        value={exampleId}
        onChange={(event) => {
          const next = SQL_EXAMPLES.find((candidate) => candidate.id === event.target.value);
          setExampleId(event.target.value);
          if (next) setSql(next.sql);
          setRun(null);
        }}
      >
        <option value="">Examples…</option>
        {SQL_EXAMPLES.map((candidate) => (
          <option key={candidate.id} value={candidate.id}>
            {candidate.label}
          </option>
        ))}
      </select>
      {example?.explanation.map((paragraph) => (
        <p key={paragraph} className="text-xs leading-relaxed text-white/65">
          {paragraph}
        </p>
      ))}
      <textarea
        aria-label="SQL"
        spellCheck={false}
        rows={12}
        className={`${inputClass} resize-y font-mono text-xs leading-relaxed`}
        value={sql}
        onChange={(event) => {
          setSql(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            execute();
          }
        }}
      />
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="flex items-center gap-1.5 rounded-md bg-violet-600 px-3 py-1 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50"
          disabled={busy}
          onClick={execute}
        >
          <Play className="size-3.5" />
          {busy ? 'Running…' : 'Run'}
          <span className="text-white/60">Ctrl+Enter</span>
        </button>
        <button
          type="button"
          className={`${buttonClass} ml-auto`}
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void resetDatabase(nodeId)
              .then(() => {
                setRun(null);
                labStore.getState().showToast('info', 'Database reset: all tables are gone.');
              })
              .finally(() => {
                setBusy(false);
              });
          }}
        >
          <RotateCcw className="size-3.5" />
          Reset database
        </button>
      </div>
      {run && (
        <div className="space-y-3" aria-label="SQL results">
          {run.results.map((result, index) => (
            <ResultTable key={index} result={result} />
          ))}
          {run.error !== null && (
            <pre
              role="alert"
              className="whitespace-pre-wrap rounded border border-red-500/30 bg-red-950/40 p-2 font-mono text-xs text-red-200"
            >
              {run.error}
            </pre>
          )}
          {run.results.length === 0 && run.error === null && (
            <p className="text-xs text-white/45">Nothing to run: the editor has no statements.</p>
          )}
        </div>
      )}
    </div>
  );
}
