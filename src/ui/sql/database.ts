import type { PGlite } from '@electric-sql/pglite';
import { splitStatements } from '../../engine/sql/statements';

export type SqlCell = string | null;

export interface StatementResult {
  sql: string;
  command: string | null;
  columns: string[];
  rows: SqlCell[][];
  affectedRows: number | null;
}

export interface SqlRun {
  results: StatementResult[];
  /** Set when a statement failed; the results before it are kept. */
  error: string | null;
}

export const LOAD_FAILURE =
  'The SQL engine (PGlite, about 3 MB) could not be loaded. Check your connection and reload the page; the rest of the lab keeps working.';

// One in-memory database per Postgres node, alive until the page reloads.
const databases = new Map<string, Promise<PGlite>>();

function open(nodeId: string): Promise<PGlite> {
  const existing = databases.get(nodeId);
  if (existing) return existing;
  const created = import('@electric-sql/pglite').then(async ({ PGlite: Database }) => {
    const db = new Database();
    await db.waitReady;
    return db;
  });
  // A failed load must not stay cached, or going back online would not help.
  created.catch(() => {
    databases.delete(nodeId);
  });
  databases.set(nodeId, created);
  return created;
}

export async function resetDatabase(nodeId: string): Promise<void> {
  const existing = databases.get(nodeId);
  databases.delete(nodeId);
  if (!existing) return;
  try {
    await (await existing).close();
  } catch {
    // The old instance is dropped either way.
  }
}

function cell(value: unknown): SqlCell {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') return JSON.stringify(value);
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') {
    return String(value);
  }
  return '';
}

/** `ERROR:  <message>` like psql, plus the SQLSTATE when the driver has one. */
export function formatSqlError(error: unknown): string {
  if (!(error instanceof Error)) return 'ERROR:  unknown error';
  const code = 'code' in error && typeof error.code === 'string' ? ` (SQLSTATE ${error.code})` : '';
  return `ERROR:  ${error.message}${code}`;
}

export async function runSql(nodeId: string, script: string): Promise<SqlRun> {
  let db: PGlite;
  try {
    db = await open(nodeId);
  } catch {
    return { results: [], error: LOAD_FAILURE };
  }
  const run: SqlRun = { results: [], error: null };
  for (const sql of splitStatements(script)) {
    try {
      const result = await db.query<unknown[]>(sql, [], { rowMode: 'array' });
      run.results.push({
        sql,
        command: 'command' in result && typeof result.command === 'string' ? result.command : null,
        columns: result.fields.map((field) => field.name),
        rows: result.rows.map((row) => row.map(cell)),
        affectedRows: result.affectedRows ?? null,
      });
    } catch (error) {
      run.error = formatSqlError(error);
      break;
    }
  }
  return run;
}
