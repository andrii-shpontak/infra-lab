import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { SQL_EXAMPLES } from './examples';
import { splitStatements } from './statements';

async function run(sql: string): Promise<string | null> {
  const db = new PGlite();
  try {
    for (const statement of splitStatements(sql)) await db.query(statement);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    await db.close();
  }
}

describe('SQL examples against a real PGlite', () => {
  it.each(SQL_EXAMPLES.filter((example) => example.id !== 'breaking-migration'))(
    '$label runs cleanly',
    async (example) => {
      expect(await run(example.sql)).toBeNull();
    },
  );

  it('the breaking migration fails only on the old code query, with the Postgres message', async () => {
    expect(await run(SQL_EXAMPLES.find((e) => e.id === 'breaking-migration')?.sql ?? '')).toBe(
      'column "full_name" does not exist',
    );
  });

  it('can be run twice on the same database', async () => {
    const db = new PGlite();
    for (const example of SQL_EXAMPLES) {
      if (example.id === 'breaking-migration') continue;
      for (let round = 0; round < 2; round += 1) {
        for (const statement of splitStatements(example.sql)) await db.query(statement);
      }
    }
    await db.close();
  });
});
