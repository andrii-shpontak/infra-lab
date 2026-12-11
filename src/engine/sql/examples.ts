export interface SqlExample {
  id: string;
  label: string;
  /** What the script shows, one paragraph per entry. */
  explanation: string[];
  sql: string;
}

export const SQL_EXAMPLES: readonly SqlExample[] = [
  {
    id: 'create-table',
    label: 'Create a table',
    explanation: [
      'A table, a few rows and a query: the smallest round trip through a real PostgreSQL running in your browser.',
    ],
    sql: `DROP TABLE IF EXISTS users;

CREATE TABLE users (
  id serial PRIMARY KEY,
  full_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO users (full_name) VALUES ('Ada Lovelace'), ('Alan Turing');

SELECT id, full_name FROM users ORDER BY id;`,
  },
  {
    id: 'expand-contract',
    label: 'Expand-contract migration',
    explanation: [
      'Renaming full_name to name in three safe steps. While a rolling deploy runs, the old and the new version of the app share this one database, so every step has to work for both.',
      'Expand adds the new column and leaves the old one alone: old code never mentions the new column, so its queries keep working. Backfill copies the data. New code can now read name while old code still reads full_name.',
      'Contract drops the old column only after no running version reads it. That is a separate, later release.',
    ],
    sql: `DROP TABLE IF EXISTS users;
CREATE TABLE users (id serial PRIMARY KEY, full_name text NOT NULL);
INSERT INTO users (full_name) VALUES ('Ada Lovelace'), ('Alan Turing');

-- Step 1, expand: add the new column. Nullable, so old code that inserts without it still works.
ALTER TABLE users ADD COLUMN name text;

-- Step 2, backfill: copy the data over.
UPDATE users SET name = full_name WHERE name IS NULL;

-- The OLD version of the app still works:
SELECT id, full_name FROM users;

-- The NEW version of the app works too:
SELECT id, name FROM users;

-- Step 3, contract: in a later release, once no instance reads full_name.
ALTER TABLE users DROP COLUMN full_name;
SELECT id, name FROM users;`,
  },
  {
    id: 'breaking-migration',
    label: 'Breaking migration',
    explanation: [
      'A plain rename is one step, so there is a window where the database already has the new schema and the old containers still run the old code.',
      'The last query is what the old version sends. The error Postgres returns is exactly what the Simulate tab counts as a 500 during a deploy with a breaking migration.',
    ],
    sql: `DROP TABLE IF EXISTS users;
CREATE TABLE users (id serial PRIMARY KEY, full_name text NOT NULL);
INSERT INTO users (full_name) VALUES ('Ada Lovelace'), ('Alan Turing');

-- The migration of the new release:
ALTER TABLE users RENAME COLUMN full_name TO name;

-- The new version of the app is fine:
SELECT id, name FROM users;

-- The old version, still running during the rollout, now fails every request:
SELECT id, full_name FROM users;`,
  },
  {
    id: 'connection-limit',
    label: 'Connection limit',
    explanation: [
      'Every app instance keeps a pool of connections open, so instances times pool size must fit under max_connections. Above it Postgres answers "sorry, too many clients already".',
      'PGlite runs a single connection, so this only reads the setting; the simulation uses the Max connections value from the Settings tab.',
    ],
    sql: `SHOW max_connections;

-- 3 replicas x a pool of 10 = 30 connections, before any migration job or psql session.
SELECT 3 * 10 AS app_connections, current_setting('max_connections')::int AS max_connections;`,
  },
];
