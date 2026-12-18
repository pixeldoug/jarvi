import assert from 'node:assert/strict';
import { it } from 'node:test';
import { getDatabase, initializeDatabase } from '../../database';
import { calendarDb, calendarTransaction } from './store';

it('isolates an in-memory calendar rollback from the ordinary task writer', async () => {
  process.env.DATABASE_URL = 'sqlite::memory:';
  await initializeDatabase();
  const db = getDatabase();
  try {
    await db.exec('CREATE TABLE test_tasks (id TEXT PRIMARY KEY)');
    await assert.rejects(calendarTransaction('ana', async () => {
      await calendarDb.exec("INSERT INTO test_tasks VALUES ('calendar')", []);
      // A second writer must never report success inside the calendar transaction.
      await assert.rejects(db.run("INSERT INTO test_tasks VALUES ('other')"), /locked|busy/i);
      throw new Error('abort calendar');
    }), /abort calendar/);
    await db.run("INSERT INTO test_tasks VALUES ('other')");
    await calendarTransaction('ana', async () => {
      assert.deepEqual(await calendarDb.many('SELECT * FROM test_tasks', []), [{ id: 'other' }]);
    });
  } finally {
    await db.close();
  }
});
