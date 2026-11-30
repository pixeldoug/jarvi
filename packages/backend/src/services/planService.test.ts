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
      await recordFreeUsage('none', 'note');
    }
    const check = await checkQuota('none', 'note');
    assert.equal(check.allowed, false);
    assert.equal(check.used, FREE_LIMITS.note);
    assert.equal(planLimitBody('note', check).error, 'plan_limit_reached');
  });

  it('checks a batch against what is left', async () => {
    await recordFreeUsage('expired', 'task', 13);
    assert.equal((await checkQuota('expired', 'task', 2)).allowed, true);
    assert.equal((await checkQuota('expired', 'task', 3)).allowed, false);
  });

  it('never limits nor counts Pro', async () => {
    await recordFreeUsage('paid', 'conversation', 50);
    assert.equal((await getUsage('paid')).conversation, 0);
    const check = await checkQuota('paid', 'conversation', 100);
    assert.equal(check.allowed, true);
    assert.equal(check.limit, null);
  });

  it('counts per calendar month in UTC', () => {
    assert.equal(usagePeriod(new Date('2026-11-30T23:59:00Z')), '2026-11');
    assert.equal(usageResetsAt(new Date('2026-11-15T10:00:00Z')), '2026-12-01T00:00:00.000Z');
    assert.equal(usageResetsAt(new Date('2026-12-31T10:00:00Z')), '2027-01-01T00:00:00.000Z');
  });
});
