import { describe, expect, it } from 'vitest';
import { app, database, findingsOf, graphOf } from '../../testing';
import { databaseNoVolume } from './database-no-volume';

describe('database-no-volume', () => {
  it('flags a database without a volume', () => {
    const db = database('postgres');
    db.volume = null;
    expect(findingsOf(databaseNoVolume, graphOf(db)).map((f) => f.message)).toEqual([
      'postgres has no volume: its data is gone when the container is recreated.',
    ]);
  });

  it('stays quiet with a volume, and for apps', () => {
    expect(findingsOf(databaseNoVolume, graphOf(database('postgres'), app('api')))).toEqual([]);
  });
});
