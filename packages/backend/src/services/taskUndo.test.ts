import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import express from 'express';
import { JSON_BODY_LIMIT } from '../config/requestLimits';
import { getDatabase, initializeDatabase } from '../database';
import { FREE_LIMITS, getUsage, recordFreeUsage, recordUsage, releaseUsage } from './planService';
import * as sqliteWrites from '../database/sqliteWrites';
import * as recurrence from './recurrenceService';
import {
  createRemindersForTask, getReminderCallMessage, processDueReminders, replaceRemindersForTask,
} from './reminderService';
import { deleteWithUndo, restoreDeletedTask } from './taskUndo';

const dir = mkdtempSync(path.join(tmpdir(), 'jarvi-undo-'));
const user = { id: 'test', email: 'undo@example.test', name: 'Test' };
const limit = FREE_LIMITS.task;
const slots = Array.from({ length: limit }, (_, i) => 'slot-' + i);
let server: Server;
let endpoint: string;
let token: string;

async function request(id: string, receipt?: string) {
  const response = await fetch(`${endpoint}/${id}${receipt ? '/restore' : '?undo=1'}`, {
    method: receipt ? 'POST' : 'DELETE',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Jarvi-Locale': 'pt-BR' },
    body: receipt ? JSON.stringify({ receipt }) : undefined,
  });
  return { status: response.status, data: await response.json() as { id: string; receipt: string; error: string; source_note_id?: string | null } };
}

async function revoke(note: string, owner = 'author') {
  const { generateToken } = await import('../middleware/auth');
  const auth = generateToken({ id: owner, name: owner, email: `${owner}@example.test` });
  const response = await fetch(new URL(`/api/notes/${note}/shares/${note}`, endpoint), {
    method: 'DELETE', headers: { Authorization: `Bearer ${auth}` },
  });
  return response.status;
}

async function add(id: string, source = 'manual') {
  await getDatabase().run('INSERT INTO tasks (id, user_id, title, source) VALUES (?, ?, ?, ?)', id, user.id, id, source);
}

describe('task undo through the authenticated router', () => {
  before(async () => {
    process.env.DATABASE_URL = `sqlite:${path.join(dir, 'test.db')}`;
    process.env.JWT_SECRET = 'a'.repeat(64);
    process.env.JARVI_FORCE_PLAN = 'free';
    delete process.env.GOOGLE_CALENDAR_REDIRECT_URI;
    await initializeDatabase();
    const { generateToken } = await import('../middleware/auth');
    const { default: routes } = await import('../routes/taskRoutes');
    const { default: users } = await import('../routes/userRoutes');
    const { localeMiddleware } = await import('../middleware/locale');
    token = generateToken(user);
    const { default: shares } = await import('../routes/noteShareRoutes');
    const app = express().use(express.json({ limit: JSON_BODY_LIMIT }), localeMiddleware)
      .use('/api/tasks', routes).use('/api/users', users).use('/api', shares);
    await new Promise<void>((resolve, reject) => {
      server = app.listen(0, '127.0.0.1', resolve).on('error', reject);
    });
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/tasks`;
  });

  beforeEach(async () => {
    await getDatabase().exec(`DELETE FROM task_reminders; DELETE FROM task_description_versions;
      DELETE FROM task_subtasks; DELETE FROM tasks; DELETE FROM plan_usage_items; DELETE FROM task_undo_receipts`);
    await getDatabase().run("INSERT OR IGNORE INTO users (id, email, name, password, subscription_status) VALUES (?, ?, ?, '-', 'none')",
      user.id, user.email, user.name);
    process.env.JARVI_FORCE_PLAN = 'free';
  });

  after(async () => {
    if (server?.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    await getDatabase().close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('round-trips a quote-heavy description through the 75 MiB HTTP parser and preserves the opt-out', async () => {
    const description = '"'.repeat(20 * 1024 * 1024);
    const body = JSON.stringify({ title: 'Large', description, calendar_export: false });
    assert.ok(Buffer.byteLength(body) < JSON_BODY_LIMIT);
    // The original nested JSON exceeded the parser limit before restoreTask ran.
    assert.ok(Buffer.byteLength(JSON.stringify({ receipt: body })) > JSON_BODY_LIMIT);
    const created = await fetch(endpoint, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body,
    });
    assert.equal(created.status, 201);
    const { id } = await created.json() as { id: string };
    const deleted = await request(id);
    assert.equal(deleted.status, 200);
    const { receipt } = deleted.data;
    assert.ok(receipt);
    assert.ok(Buffer.byteLength(JSON.stringify({ receipt })) <= JSON_BODY_LIMIT);
    assert.equal((await request(id, receipt + 'x')).status, 404);
    const restored = await request(id, receipt);
    assert.equal(restored.status, 201);
    assert.equal(restored.data.id, id);
    const row = await getDatabase().get('SELECT description, calendar_export FROM tasks WHERE id = ?', id);
    assert.ok(row.description === description);
    assert.equal(row.calendar_export, 0);
    assert.equal((await request(id, receipt)).status, 404);
  });

  it('restores imported, previous-month and Pro items at the free limit without charging them', async () => {
    await recordUsage(user.id, 'task', slots);
    await add('import', 'google_calendar');
    await add('old');
    await recordUsage(user.id, 'task', ['old']);
    await getDatabase().run("UPDATE plan_usage_items SET period = '2020-01' WHERE item_id = 'old'");
    process.env.JARVI_FORCE_PLAN = 'pro';
    await add('pro');
    await recordFreeUsage(user.id, 'task', ['pro']);
    process.env.JARVI_FORCE_PLAN = 'free';
    for (const id of ['import', 'old', 'pro']) {
      const deleted = await request(id);
      assert.equal(deleted.status, 200);
      assert.equal((await getUsage(user.id)).task, limit);
      const restored = await request(id, deleted.data.receipt);
      assert.equal(restored.status, 201);
      assert.equal(restored.data.id, id);
      assert.equal((await getUsage(user.id)).task, limit);
      assert.equal((await request(id, deleted.data.receipt)).status, 404);
    }
  });

  for (const state of ['owned', 'shared', 'deleted', 'unshared', 'revoking']) {
    it(`restores a task with only an accessible source note (${state})`, async () => {
      const db = getDatabase();
      const id = 'note-' + state;
      const owner = state === 'owned' ? user.id : 'author';
      await db.run("INSERT OR IGNORE INTO users (id, email, name, password) VALUES ('author', 'author@example.test', 'Author', '-')");
      await db.run("INSERT INTO notes (id, user_id, title, content) VALUES (?, ?, 'Note', '{}')", id, owner);
      if (owner !== user.id) {
        await db.run(`INSERT INTO note_shares (id, note_id, owner_id, shared_with_user_id, permission)
          VALUES (?, ?, ?, ?, 'write')`, id, id, owner, user.id);
      }
      await add(id, 'notes');
      await db.run("UPDATE tasks SET source_note_id = ?, calendar_export = FALSE WHERE id = ?", id, id);
      const { data: { receipt } } = await request(id);
      if (state === 'deleted') {
        const { deleteNote } = await import('./noteService');
        await deleteNote(id);
      }
      if (state === 'unshared') assert.equal(await revoke(id), 200);
      const [restored, revocation] = await Promise.all([
        request(id, receipt),
        state === 'revoking' ? revoke(id) : undefined,
      ]);
      const expected = state === 'owned' || state === 'shared' ? id : null;
      assert.equal(restored.status, 201);
      // Either request may finish first. Once both commit, access must be gone.
      if (state === 'revoking') assert.equal(revocation, 200);
      else assert.equal(restored.data.source_note_id, expected);
      assert.deepEqual(await db.get('SELECT source, source_note_id, calendar_export FROM tasks WHERE id = ?', id),
        { source: 'notes', source_note_id: expected, calendar_export: 0 });
    });
  }

  it('unlinks only the revoked recipient after undo, atomically with the share', async () => {
    const db = getDatabase();
    await db.exec(`
      INSERT OR IGNORE INTO users (id, email, name, password) VALUES
        ('author', 'author@example.test', 'Author', '-'), ('reader', 'reader@example.test', 'Reader', '-');
      INSERT INTO notes (id, user_id, title, content) VALUES ('shared', 'author', 'Note', '{}');
      INSERT INTO note_shares (id, note_id, owner_id, shared_with_user_id, permission) VALUES
        ('shared', 'shared', 'author', 'test', 'read'), ('other', 'shared', 'author', 'reader', 'write');
      INSERT INTO tasks (id, user_id, title, source, source_note_id, calendar_export)
        SELECT id, id, 'Keep', 'notes', 'shared', FALSE FROM users WHERE id IN ('test', 'author', 'reader');
    `);
    const { data: { receipt } } = await request(user.id);
    assert.equal((await request(user.id, receipt)).data.source_note_id, 'shared');
    assert.equal(await revoke('shared', 'reader'), 404);
    await db.exec(`CREATE TRIGGER block_unlink BEFORE UPDATE OF source_note_id ON tasks
      WHEN OLD.id = 'test' BEGIN SELECT RAISE(ABORT, 'unlink failed'); END`);
    try {
      assert.equal(await revoke('shared'), 500);
      assert.ok(await db.get("SELECT 1 FROM note_shares WHERE id = 'shared'"));
      assert.equal((await db.get("SELECT source_note_id FROM tasks WHERE id = 'test'")).source_note_id, 'shared');
    } finally {
      await db.exec('DROP TRIGGER block_unlink');
    }
    assert.equal(await revoke('shared'), 200);
    assert.equal(await revoke('shared'), 404);
    assert.deepEqual(await db.all('SELECT user_id, source_note_id FROM tasks ORDER BY user_id'), [
      { user_id: 'author', source_note_id: 'shared' },
      { user_id: 'reader', source_note_id: 'shared' },
      { user_id: user.id, source_note_id: null },
    ]);
    assert.deepEqual(await db.get("SELECT title, source, calendar_export FROM tasks WHERE id = 'test'"),
      { title: 'Keep', source: 'notes', calendar_export: 0 });
  });

  it('unlinks a restored task only when deletion of its source note commits', async () => {
    const db = getDatabase();
    const { deleteNote } = await import('./noteService');
    await db.run("INSERT INTO notes (id, user_id, title, content) VALUES ('source', ?, 'Note', '{}')", user.id);
    await add('linked', 'notes');
    await db.run("UPDATE tasks SET source_note_id = 'source' WHERE id = 'linked'");
    const { data: { receipt } } = await request('linked');
    assert.equal((await request('linked', receipt)).status, 201);
    const link = async () => (await db.get("SELECT source_note_id FROM tasks WHERE id = 'linked'")).source_note_id;
    await db.exec(`CREATE TRIGGER block_note_delete BEFORE DELETE ON notes
      WHEN OLD.id = 'source' BEGIN SELECT RAISE(ABORT, 'delete failed'); END`);
    try {
      await assert.rejects(deleteNote('source'), /delete failed/);
      assert.equal(await link(), 'source');
    } finally {
      await db.exec('DROP TRIGGER block_note_delete');
    }
    await deleteNote('source');
    assert.equal(await link(), null);
  });

  it('keeps the original wall-clock timestamps including fractional seconds', async () => {
    const db = getDatabase();
    await add('local-time');
    const stored = {
      due_date: '2026-12-19 00:00:00', recurrence_until: '2027-03-28 02:30:00.912345', created_at: '2026-12-18 23:59:59.999987',
    };
    await db.run("UPDATE tasks SET due_date = ?, recurrence_until = ?, created_at = ? WHERE id = 'local-time'",
      stored.due_date, stored.recurrence_until, stored.created_at);
    const { data: { receipt } } = await request('local-time');
    assert.equal((await request('local-time', receipt)).status, 201);
    assert.deepEqual(await db.get("SELECT due_date, recurrence_until, created_at FROM tasks WHERE id = 'local-time'"), stored);
  });

  it('unlinks only notes of a deleted account whether its recipient undoes before or after deletion', async t => {
    const db = getDatabase();
    const stripe = await import('./stripeService');
    t.mock.method(stripe, 'cancelSubscriptionForDeletion', async () => {});
    const { generateToken } = await import('../middleware/auth');
    const owner = generateToken({ id: 'leaving', name: 'Leaving', email: 'leaving@example.test' });
    const removeOwner = () => fetch(new URL('/api/users/me', endpoint), {
      method: 'DELETE', headers: { Authorization: `Bearer ${owner}` },
    });
    await db.exec(`
      INSERT INTO users (id, email, name, password) VALUES ('leaving', 'leaving@example.test', 'Leaving', '-');
      INSERT INTO notes (id, user_id, title, content) VALUES
        ('gone-note', 'leaving', 'Leaving', '{}'), ('kept-note', 'test', 'Keep', '{}');
      INSERT INTO note_shares (id, note_id, owner_id, shared_with_user_id, permission) VALUES
        ('outgoing', 'gone-note', 'leaving', 'test', 'read'), ('incoming', 'kept-note', 'test', 'leaving', 'write');
      INSERT INTO tasks (id, user_id, title, source, source_note_id, calendar_export) VALUES
        ('first', 'test', 'First', 'notes', 'gone-note', FALSE),
        ('last', 'test', 'Last', 'notes', 'gone-note', FALSE),
        ('own', 'test', 'Own', 'notes', 'kept-note', TRUE);
    `);
    const first = await request('first');
    const last = await request('last');
    assert.equal((await request('first', first.data.receipt)).data.source_note_id, 'gone-note');

    await db.exec(`CREATE TRIGGER block_account_delete BEFORE DELETE ON users
      WHEN OLD.id = 'leaving' BEGIN SELECT RAISE(ABORT, 'delete failed'); END`);
    try {
      assert.equal((await removeOwner()).status, 500);
      assert.equal((await db.get("SELECT source_note_id FROM tasks WHERE id = 'first'")).source_note_id, 'gone-note');
      assert.ok(await db.get("SELECT 1 FROM note_shares WHERE id = 'outgoing'"));
    } finally {
      await db.exec('DROP TRIGGER block_account_delete');
    }
    assert.equal((await removeOwner()).status, 200);
    assert.equal(await db.get("SELECT 1 FROM notes WHERE id = 'gone-note'"), undefined);
    assert.equal((await request('last', last.data.receipt)).status, 201);
    assert.deepEqual(await db.all('SELECT title, source_note_id, calendar_export FROM tasks ORDER BY id'), [
      { title: 'First', source_note_id: null, calendar_export: 0 },
      { title: 'Last', source_note_id: null, calendar_export: 0 },
      { title: 'Own', source_note_id: 'kept-note', calendar_export: 1 },
    ]);
  });

  it('invalidates undo when deleting the SQLite account, including a request already in flight', async t => {
    const db = getDatabase();
    const stripe = await import('./stripeService');
    t.mock.method(stripe, 'cancelSubscriptionForDeletion', async () => {});
    const { saveConnection, claimLink, listLinks } = await import('./googleCalendar/store');
    const sync = await import('./googleCalendar/sync');
    const connectionId = await saveConnection(user.id, { accessToken: 'fake', refreshToken: 'fake' }, user.email);
    await add('gone');
    await recordUsage(user.id, 'task', ['gone']);
    await claimLink({
      connectionId, taskId: 'gone', userId: user.id, eventId: 'test-event',
      direction: 'export', fingerprint: 'original', eventDate: null,
    });
    const { data: { receipt } } = await request('gone');
    await db.run("INSERT INTO users (id, email, name, password) VALUES ('other', 'other@example.test', 'Other', '-')");
    await db.run("INSERT INTO task_undo_receipts (user_id, task_id, digest, expires_at) VALUES ('other', 'other-task', 'keep', ?)", Date.now() + 30_000);
    const row = await db.get("SELECT * FROM task_undo_receipts WHERE task_id = 'gone'");
    assert.ok(row);
    // The first validation passed. Finish account deletion before consuming
    // the receipt, as if another request held the outbound lock.
    t.mock.method(sync, 'serializeCalendarChange', async (_id: string, work: () => Promise<unknown>) => {
      const response = await fetch(new URL('/api/users/me', endpoint), {
        method: 'DELETE', headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(response.status, 200);
      assert.equal(await db.get('SELECT id FROM users WHERE id = ?', user.id), undefined);
      assert.equal(await db.get('SELECT 1 FROM task_undo_receipts WHERE user_id = ?', user.id), undefined);
      // Also simulate an orphan receipt left by a previous version without
      // SQLite foreign key enforcement. It must fail the transactional check.
      await db.run('INSERT INTO task_undo_receipts (user_id, task_id, digest, expires_at) VALUES (?, ?, ?, ?)',
        row.user_id, row.task_id, row.digest, row.expires_at);
      return work();
    }, { times: 1 });
    assert.equal((await request('gone', receipt)).status, 404);
    assert.equal((await request('gone', receipt)).status, 404);
    assert.equal(await db.get('SELECT 1 FROM tasks WHERE user_id = ?', user.id), undefined);
    assert.deepEqual(await listLinks(user.id), []);
    assert.ok(await db.get("SELECT 1 FROM task_undo_receipts WHERE user_id = 'other'"));
    assert.equal((await getUsage(user.id)).task, 0);
  });

  it('consumes a receipt from before child snapshots and restore reservations once', async () => {
    const receipt = JSON.stringify({
      nonce: 'legacy', task: { title: 'Original', calendar_export: false }, link: null, chargedPeriod: null,
    });
    await getDatabase().run(
      `INSERT INTO task_undo_receipts (user_id, task_id, digest, expires_at) VALUES (?, 'legacy', ?, ?)`,
      user.id, createHash('sha256').update(receipt).digest('hex'), Date.now() + 30_000,
    );
    assert.equal((await request('legacy', receipt)).status, 201);
    assert.equal((await request('legacy', receipt)).status, 404);
    assert.deepEqual(await getDatabase().get("SELECT title, calendar_export FROM tasks WHERE id = 'legacy'"),
      { title: 'Original', calendar_export: 0 });
  });

  it('restores children atomically and keeps only eligible reminder schedules with new IDs', async () => {
    const db = getDatabase();
    await add('family');
    await db.exec(`
      INSERT INTO task_subtasks VALUES ('sub','family','test','Check',1,'2025-01-01','2025-02-01');
      INSERT INTO task_description_versions VALUES ('v1','family','test','Previous','manual','2025-01-01');
    `);
    const rows = (table: string) => db.all(`SELECT * FROM ${table} WHERE task_id = 'family'`);
    const subtasks = await rows('task_subtasks');
    const versions = await rows('task_description_versions');
    const future = '2099-01-01T12:15:00.000Z';
    const past = '2001-01-01T00:00:00.000Z';
    const config = JSON.stringify({ offset: { amount: 15, unit: 'minutes', direction: 'before' } });
    for (const status of ['pending', 'scheduled', 'cancelled', 'sent', 'failed', 'due', 'recurring']) {
      const recurring = status === 'recurring';
      await db.run(`INSERT INTO task_reminders
        (id, task_id, user_id, channel, schedule_type, config, timezone, trigger_at, status)
        VALUES (?, 'family', 'test', 'whatsapp', ?, ?, 'America/Sao_Paulo', ?, ?)`,
        'old-' + status, recurring ? 'recurring' : 'relative',
        recurring ? JSON.stringify({ frequency: 'daily', time: '10:00' }) : config,
        recurring || status === 'due' ? past : status === 'pending' ? null : future,
        recurring || status === 'due' ? 'scheduled' : status);
    }
    const { data: { receipt } } = await request('family');
    assert.ok(receipt);
    const empty = async () => {
      assert.equal(await db.get("SELECT id FROM tasks WHERE id = 'family'"), undefined);
      for (const table of ['task_subtasks', 'task_description_versions', 'task_reminders']) {
        assert.deepEqual(await rows(table), []);
      }
    };
    await empty();
    await db.exec(`CREATE TRIGGER fail_child BEFORE INSERT ON task_reminders
      BEGIN SELECT RAISE(ABORT, 'failed reminder restore'); END`);
    try {
      assert.equal((await request('family', receipt)).status, 500);
      await empty();
    } finally {
      await db.exec('DROP TRIGGER fail_child');
    }
    assert.equal((await request('family', receipt)).status, 201);
    assert.deepEqual(await rows('task_subtasks'), subtasks);
    assert.deepEqual(await rows('task_description_versions'), versions);
    const reminders = await rows('task_reminders');
    assert.equal(reminders.length, 3);
    assert.ok(reminders.every(r => !r.id.startsWith('old-') && r.timezone === 'America/Sao_Paulo'));
    assert.ok(reminders.some(r => r.status === 'pending' && r.trigger_at === null && r.config === config));
    assert.ok(reminders.some(r => r.status === 'scheduled' && r.trigger_at === future && r.config === config));
    assert.ok(reminders.some(r => r.schedule_type === 'recurring' && Date.parse(r.trigger_at) > Date.now()));
    assert.equal((await request('family', receipt)).status, 404);
  });

  for (const write of [createRemindersForTask, replaceRemindersForTask]) {
    it(`serializes ${write.name} with delete and undo from the first task read`, async t => {
      await add('writing');
      const db = getDatabase();
      await db.run("UPDATE tasks SET due_date = '2099-01-01', time = '10:00' WHERE id = 'writing'");
      const transaction = sqliteWrites.withSqliteTransaction;
      let deletion: ReturnType<typeof deleteWithUndo> | undefined;
      t.mock.method(sqliteWrites, 'withSqliteTransaction', (work: (handle: typeof db) => Promise<unknown>) =>
        transaction(async handle => {
          const all = handle.all.bind(handle);
          t.mock.method(handle, 'all', async (sql: string, ...args: unknown[]) => {
            const rows = await all(sql, ...args);
            if (!deletion && sql.includes('FROM tasks')) deletion = deleteWithUndo(user.id, 'writing');
            return rows;
          });
          return work(handle);
        }), { times: 1 });
      const [original] = await write('writing', user.id, [{
        channel: 'whatsapp', type: 'relative', offset: { amount: 15, unit: 'minutes', direction: 'before' },
      }]);
      assert.ok(deletion);
      const receipt = await deletion;
      assert.ok(receipt);
      assert.deepEqual(await db.all("SELECT id FROM task_reminders WHERE task_id = 'writing'"), []);
      assert.ok(await restoreDeletedTask(user.id, 'writing', receipt));
      const rows = await db.all("SELECT id, trigger_at FROM task_reminders WHERE task_id = 'writing'");
      assert.equal(rows.length, 1);
      assert.notEqual(rows[0].id, original.id);
      assert.equal(rows[0].trigger_at, '2099-01-01T12:45:00.000Z');
    });
  }

  it('rolls back replacement as a unit if the last new reminder fails', async () => {
    await add('atomic');
    const db = getDatabase();
    const [original] = await createRemindersForTask('atomic', user.id, [
      { channel: 'call', type: 'absolute', scheduledAt: '2099-01-01T10:00' },
    ]);
    await db.exec(`CREATE TRIGGER reject_call BEFORE INSERT ON task_reminders WHEN NEW.channel = 'call'
      BEGIN SELECT RAISE(ABORT, 'rejected call'); END`);
    try {
      await assert.rejects(replaceRemindersForTask('atomic', user.id, [
        { channel: 'whatsapp', type: 'absolute', scheduledAt: '2099-01-01T11:00' },
        { channel: 'call', type: 'absolute', scheduledAt: '2099-01-01T12:00' },
      ]), /rejected call/);
    } finally {
      await db.exec('DROP TRIGGER reject_call');
    }
    assert.deepEqual(await db.all("SELECT id FROM task_reminders WHERE task_id = 'atomic'"), [{ id: original.id }]);
  });

  it('keeps the new reminder if an old completion resumes after undo and reopening', async t => {
    const db = getDatabase();
    await add('reopen');
    await db.run("UPDATE tasks SET recurrence_type = 'daily' WHERE id = 'reopen'");
    const toggle = () => fetch(`${endpoint}/reopen/toggle`, {
      method: 'PATCH', headers: { Authorization: `Bearer ${token}` },
    });
    let freshId: string | undefined;
    t.mock.method(recurrence, 'generateNextOccurrenceIfRecurring', async () => {
      const { data: { receipt } } = await request('reopen');
      assert.equal((await request('reopen', receipt)).status, 201);
      assert.equal((await toggle()).status, 200);
      const [fresh] = await createRemindersForTask('reopen', user.id, [
        { channel: 'call', type: 'absolute', scheduledAt: '2099-01-01T11:00' },
      ]);
      freshId = fresh.id;
      return null;
    }, { times: 1 });
    assert.equal((await toggle()).status, 200);
    assert.ok(freshId);
    const status = async () => (await db.get('SELECT status FROM task_reminders WHERE id = ?', freshId)).status;
    assert.equal(await status(), 'scheduled');
    await db.run("UPDATE tasks SET recurrence_type = 'none' WHERE id = 'reopen'");
    assert.equal((await toggle()).status, 200);
    assert.equal(await status(), 'cancelled');
  });

  it('uses the current zone for a missed recurrence and leaves a future instant alone', async t => {
    const db = getDatabase();
    await add('travel');
    const [missed, future] = await createRemindersForTask('travel', user.id, [
      { channel: 'whatsapp', type: 'recurring', time: '09:00', frequency: 'daily' },
      { channel: 'call', type: 'recurring', time: '11:00', frequency: 'daily' },
    ]);
    await db.run("UPDATE task_reminders SET trigger_at = '2000-01-01T12:00:00.000Z' WHERE id = ?", missed.id);
    await db.run("UPDATE task_reminders SET trigger_at = '2099-01-01T14:00:00.000Z' WHERE id = ?", future.id);
    const { data: { receipt } } = await request('travel');
    await db.run("UPDATE users SET timezone = 'Asia/Tokyo' WHERE id = ?", user.id);
    t.after(async () => { await db.run("UPDATE users SET timezone = 'America/Sao_Paulo' WHERE id = ?", user.id); });
    assert.equal((await request('travel', receipt)).status, 201);
    const rows = await db.all("SELECT timezone, trigger_at FROM task_reminders WHERE task_id = 'travel' ORDER BY channel");
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0], { timezone: 'America/Sao_Paulo', trigger_at: '2099-01-01T14:00:00.000Z' });
    assert.equal(rows[1].timezone, 'Asia/Tokyo');
    assert.ok(Date.parse(rows[1].trigger_at) > Date.now());
    assert.match(rows[1].trigger_at, /T00:00:00.000Z$/);
  });

  it('does not let an older call read the restored title across a delete and undo', async t => {
    const db = getDatabase();
    await add('voice');
    await db.run(`INSERT INTO task_reminders
      (id, task_id, user_id, channel, schedule_type, config, trigger_at, status)
      VALUES ('old-call','voice','test','call','absolute',?,'2099-01-01T12:00:00.000Z','scheduled')`,
      JSON.stringify({ scheduledAt: '2099-01-01T09:00' }));
    const get = db.get.bind(db);
    let switched = false;
    t.mock.method(db, 'get', async (sql: string, ...args: unknown[]) => {
      const result = await get(sql, ...args);
      if (!switched && sql.includes('FROM task_reminders')) {
        switched = true;
        const { data: { receipt } } = await request('voice');
        assert.equal((await request('voice', receipt)).status, 201);
        await db.run("UPDATE tasks SET title = 'Replacement' WHERE id = 'voice'");
      }
      return result;
    });
    const voice = await getReminderCallMessage('old-call');
    assert.ok(switched);
    assert.doesNotMatch(voice?.message ?? '', /Replacement/);
    assert.equal(await getReminderCallMessage('old-call'), null);
    const fresh = await db.get("SELECT id FROM task_reminders WHERE task_id = 'voice'");
    assert.notEqual(fresh.id, 'old-call');
    assert.match((await getReminderCallMessage(fresh.id))!.message, /Replacement/);
  });

  it('does not cancel a newly created reminder after seeing the deleted task missing', async t => {
    const db = getDatabase();
    await add('race');
    const insert = (id: string, time: string) => db.run(`INSERT INTO task_reminders
      (id, task_id, user_id, channel, schedule_type, config, trigger_at, status)
      VALUES (?, 'race', 'test', 'whatsapp', 'absolute', ?, ?, 'scheduled')`,
      id, JSON.stringify({ scheduledAt: time }), time);
    await insert('selected', new Date(Date.now() - 1_000).toISOString());
    const get = db.get.bind(db);
    let deleted = false;
    t.mock.method(db, 'get', async (sql: string, ...args: unknown[]) => {
      if (deleted || !sql.includes('FROM tasks WHERE id = ?')) return get(sql, ...args);
      deleted = true;
      const { data: { receipt } } = await request('race');
      const missing = await get(sql, ...args);
      assert.equal(missing, undefined);
      assert.equal((await request('race', receipt)).status, 201);
      await insert('replacement', '2099-01-01T12:00:00.000Z');
      return missing;
    });
    assert.deepEqual(await processDueReminders(), { processed: 1, sent: 0, failed: 0 });
    assert.ok(deleted);
    assert.deepEqual(await db.all("SELECT id, status FROM task_reminders WHERE task_id = 'race'"),
      [{ id: 'replacement', status: 'scheduled' }]);
  });

  it('can retry the original receipt after a backend process exits before commit', async () => {
    await add('interrupted');
    await recordUsage(user.id, 'task', [...slots.slice(1), 'interrupted']);
    const { data: { receipt } } = await request('interrupted');
    // Exit a separate worker after the last SQL mutation, without running finally,
    // so recovery has to come from the database itself.
    const worker = spawnSync(process.execPath, ['--require', 'ts-node/register/transpile-only', '-e', `
      const db = require('./src/database');
      const store = require('./src/services/googleCalendar/store');
      const { restoreDeletedTask } = require('./src/services/taskUndo');
      const transaction = store.calendarTransaction;
      store.calendarTransaction = (user, work) => transaction(user, async () => {
        await work();
        process.exit(73);
      });
      db.initializeDatabase().then(() =>
        restoreDeletedTask('test', 'interrupted', require('node:fs').readFileSync(0, 'utf8'))
      );
    `], {
      cwd: path.resolve(__dirname, '../..'), input: receipt, encoding: 'utf8', timeout: 20_000,
      env: {
        NODE_ENV: 'test', DATABASE_URL: process.env.DATABASE_URL, JARVI_FORCE_PLAN: 'free',
        JWT_SECRET: 'a'.repeat(64), RESEND_API_KEY: 're_test',
      },
    });
    assert.equal(worker.status, 73, worker.error?.message ?? worker.stderr);
    assert.equal(await getDatabase().get("SELECT id FROM tasks WHERE id = 'interrupted'"), undefined);
    assert.equal((await getUsage(user.id)).task, limit - 1);
    assert.equal((await request('interrupted', receipt)).status, 201);
    assert.equal((await request('interrupted', receipt)).status, 404);
    assert.equal((await getUsage(user.id)).task, limit);
  });

  it('rolls back the task and receipt when restoring the charge fails', async () => {
    await add('rollback');
    await recordUsage(user.id, 'task', ['rollback']);
    const { data: { receipt } } = await request('rollback');
    const db = getDatabase();
    await db.exec(`CREATE TRIGGER fail_charge BEFORE INSERT ON plan_usage_items
      WHEN NEW.item_id = 'rollback' BEGIN SELECT RAISE(ABORT, 'charge failed'); END`);
    try {
      assert.equal((await request('rollback', receipt)).status, 500);
      assert.equal(await db.get("SELECT id FROM tasks WHERE id = 'rollback'"), undefined);
      assert.equal((await getUsage(user.id)).task, 0);
    } finally {
      await db.exec('DROP TRIGGER fail_charge');
    }
    assert.equal((await request('rollback', receipt)).status, 201);
    assert.equal((await getUsage(user.id)).task, 1);
  });

  it('only reclaims the released slot, respects a full month and allows a timely retry', async () => {
    await add('charged');
    await recordUsage(user.id, 'task', [...slots.slice(1), 'charged']);
    const { data: { receipt } } = await request('charged');
    assert.equal((await getUsage(user.id)).task, limit - 1);
    await recordUsage(user.id, 'task', ['replacement']);
    const denied = await request('charged', receipt);
    assert.equal(denied.status, 403);
    assert.equal(denied.data.error, 'plan_limit_reached');
    assert.equal(await getDatabase().get("SELECT id FROM tasks WHERE id = 'charged'"), undefined);
    await releaseUsage(['task'], ['replacement']);
    const attempts = await Promise.all([request('charged', receipt), request('charged', receipt)]);
    assert.deepEqual(attempts.map(a => a.status).sort(), [201, 404]);
    assert.equal((await getUsage(user.id)).task, limit);
    assert.equal((await request('charged')).status, 200);
    assert.equal((await getUsage(user.id)).task, limit - 1);
  });
});
