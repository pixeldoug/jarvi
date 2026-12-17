import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { getDatabase, initializeDatabase } from '../database';
import { __setReminderWhatsappSenderForTesting, processDueReminders } from './reminderService';

const dir = mkdtempSync(path.join(tmpdir(), 'jarvi-reminders-'));

describe('reminderService: a reminder cancelled while the sweep runs', () => {
  before(async () => {
    process.env.DATABASE_URL = `sqlite:${path.join(dir, 'test.db')}`;
    delete process.env.JARVI_FORCE_PLAN;
    await initializeDatabase();

    const db = getDatabase();
    const now = new Date().toISOString();
    const due = new Date(Date.now() - 60_000).toISOString();
    await db.run(
      `INSERT INTO users (id, email, name, password, subscription_status, whatsapp_phone, whatsapp_verified, timezone, created_at, updated_at)
       VALUES ('u1', 'u1@jarvi.test', 'U', 'x', 'active', '+5511900000001', 1, 'America/Sao_Paulo', ?, ?)`,
      [now, now],
    );
    for (const n of [1, 2]) {
      await db.run(
        `INSERT INTO tasks (id, user_id, title, completed, recurrence_type, created_at, updated_at)
         VALUES (?, 'u1', ?, 0, 'none', ?, ?)`,
        [`t${n}`, `Tarefa ${n}`, now, now],
      );
      await db.run(
        `INSERT INTO task_reminders (id, task_id, user_id, channel, schedule_type, config, trigger_at, status, created_at, updated_at)
         VALUES (?, ?, 'u1', 'whatsapp', 'recurring', '{"time":"09:00","frequency":"daily"}', ?, 'scheduled', ?, ?)`,
        [`r${n}`, `t${n}`, due, now, now],
      );
    }
  });

  after(() => {
    __setReminderWhatsappSenderForTesting(null);
    rmSync(dir, { recursive: true, force: true });
  });

  it('is not sent, and the one in flight is not scheduled again', async () => {
    const db = getDatabase();
    let sends = 0;
    // The first send is in flight when every reminder of the account is cancelled.
    __setReminderWhatsappSenderForTesting(async () => {
      sends += 1;
      await db.run(
        "UPDATE task_reminders SET status = 'cancelled' WHERE user_id = 'u1' AND status IN ('pending', 'scheduled')",
      );
    });

    await processDueReminders();

    assert.equal(sends, 1);
    const rows = await db.all<{ id: string; status: string }[]>(
      'SELECT id, status FROM task_reminders ORDER BY id',
    );
    assert.deepEqual(rows, [
      { id: 'r1', status: 'cancelled' },
      { id: 'r2', status: 'cancelled' },
    ]);
  });
});
