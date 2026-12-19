import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import express from 'express';
import { getDatabase, initializeDatabase } from '../database';
import { FREE_LIMITS, getUsage, recordFreeUsage, recordUsage, releaseUsage } from './planService';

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
  return { status: response.status, data: await response.json() as { id: string; receipt: string; error: string } };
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
    await getDatabase().run("INSERT INTO users (id, email, name, password, subscription_status) VALUES (?, ?, ?, '-', 'none')",
      user.id, user.email, user.name);
    const { generateToken } = await import('../middleware/auth');
    const { default: routes } = await import('../routes/taskRoutes');
    const { localeMiddleware } = await import('../middleware/locale');
    token = generateToken(user);
    const app = express().use(express.json(), localeMiddleware).use('/api/tasks', routes);
    await new Promise<void>((resolve, reject) => {
      server = app.listen(0, '127.0.0.1', resolve).on('error', reject);
    });
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/tasks`;
  });

  beforeEach(async () => {
    await getDatabase().exec('DELETE FROM tasks; DELETE FROM plan_usage_items; DELETE FROM task_undo_receipts');
    process.env.JARVI_FORCE_PLAN = 'free';
  });

  after(async () => {
    if (server?.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    await getDatabase().close();
    rmSync(dir, { recursive: true, force: true });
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
