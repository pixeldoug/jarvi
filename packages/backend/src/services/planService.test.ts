import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { getDatabase, initializeDatabase } from '../database';
import {
  FREE_LIMITS,
  checkQuota,
  getUsage,
  getUserPlan,
  planLimitBody,
  recordFreeUsage,
  releaseUsage,
  reserveQuota,
  usagePeriod,
  usageResetsAt,
} from './planService';

const dir = mkdtempSync(path.join(tmpdir(), 'jarvi-plan-'));

async function addUser(id: string, status: string, trialEndsAt: string | null): Promise<void> {
  const now = new Date().toISOString();
  await getDatabase().run(
    `INSERT INTO users (id, email, name, password, subscription_status, trial_ends_at, created_at, updated_at)
     VALUES (?, ?, 'Teste', 'x', ?, ?, ?, ?)`,
    [id, `${id}@jarvi.test`, status, trialEndsAt, now, now],
  );
}

describe('planService', () => {
  before(async () => {
    process.env.DATABASE_URL = `sqlite:${path.join(dir, 'test.db')}`;
    delete process.env.JARVI_FORCE_PLAN;
    await initializeDatabase();
    const day = 86_400_000;
    await addUser('trial', 'trialing', new Date(Date.now() + 3 * day).toISOString());
    await addUser('expired', 'trialing', new Date(Date.now() - day).toISOString());
    await addUser('none', 'none', null);
    await addUser('paid', 'active', null);
    await addUser('canceled', 'canceled', null);
    await addUser('race', 'none', null);
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it('matches the limits on the pricing page', () => {
    assert.deepEqual(FREE_LIMITS, { task: 15, note: 5, recording: 2, conversation: 10 });
  });

  it('treats the 7-day trial and a paid plan as Pro, anything else as Grátis', async () => {
    assert.equal((await getUserPlan('trial')).plan, 'pro');
    assert.equal((await getUserPlan('paid')).plan, 'pro');
    assert.equal((await getUserPlan('expired')).plan, 'free');
    assert.equal((await getUserPlan('none')).plan, 'free');
    assert.equal((await getUserPlan('canceled')).plan, 'free');
    assert.equal((await getUserPlan('missing')).plan, 'free');
  });

  it('lets Grátis create up to the limit, then refuses', async () => {
    for (let i = 0; i < FREE_LIMITS.note; i += 1) {
      assert.equal((await checkQuota('none', 'note')).allowed, true);
      await recordFreeUsage('none', 'note', [`note-${i}`]);
    }
    const check = await checkQuota('none', 'note');
    assert.equal(check.allowed, false);
    assert.equal(check.used, FREE_LIMITS.note);
    assert.equal(planLimitBody('note', check).error, 'plan_limit_reached');
  });

  it('checks a batch against what is left', async () => {
    await recordFreeUsage('expired', 'task', Array.from({ length: 13 }, (_, i) => `task-${i}`));
    assert.equal((await checkQuota('expired', 'task', 2)).allowed, true);
    assert.equal((await checkQuota('expired', 'task', 3)).allowed, false);
  });

  it('never limits nor counts Pro', async () => {
    await recordFreeUsage('paid', 'conversation', ['chat-1', 'chat-2']);
    assert.equal((await getUsage('paid')).conversation, 0);
    const check = await checkQuota('paid', 'conversation', 100);
    assert.equal(check.allowed, true);
    assert.equal(check.limit, null);
  });

  it('counts an item once, and gives its slot back when it is deleted', async () => {
    await recordFreeUsage('canceled', 'note', ['n1', 'n2']);
    await recordFreeUsage('canceled', 'note', ['n1']);
    assert.equal((await getUsage('canceled')).note, 2);
    for (const id of ['n3', 'n4', 'n5']) await recordFreeUsage('canceled', 'note', [id]);
    assert.equal((await checkQuota('canceled', 'note')).allowed, false);

    await releaseUsage(['note', 'recording'], ['n2']);
    assert.equal((await getUsage('canceled')).note, 4);
    assert.equal((await checkQuota('canceled', 'note')).allowed, true);
  });

  it('never lets two requests at the same time take the last slot', async () => {
    await recordFreeUsage('race', 'task', Array.from({ length: FREE_LIMITS.task - 1 }, (_, i) => `race-${i}`));
    const holds = await Promise.all([reserveQuota('race', 'task'), reserveQuota('race', 'task')]);
    const allowed = holds.filter((hold) => hold.check.allowed);
    assert.equal(allowed.length, 1);
    for (const hold of allowed) await hold.commit(['race-last']);
    for (const hold of holds) await hold.release();
    assert.equal((await getUsage('race')).task, FREE_LIMITS.task);
  });

  it('gives a held slot back when nothing is created', async () => {
    await releaseUsage(['task'], ['race-last']);
    const before = (await getUsage('race')).task;
    const hold = await reserveQuota('race', 'task');
    assert.equal(hold.check.allowed, true);
    assert.equal((await getUsage('race')).task, before + 1);
    await hold.release();
    assert.equal((await getUsage('race')).task, before);

    const kept = await reserveQuota('race', 'task');
    await kept.commit(['race-kept']);
    await kept.release();
    assert.equal((await getUsage('race')).task, before + 1);
    await releaseUsage(['task'], ['race-kept']);
    assert.equal((await getUsage('race')).task, before);
  });

  it('counts per calendar month in UTC', () => {
    assert.equal(usagePeriod(new Date('2026-11-30T23:59:00Z')), '2026-11');
    assert.equal(usageResetsAt(new Date('2026-11-15T10:00:00Z')), '2026-12-01T00:00:00.000Z');
    assert.equal(usageResetsAt(new Date('2026-12-31T10:00:00Z')), '2027-01-01T00:00:00.000Z');
  });
});
