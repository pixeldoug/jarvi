import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { open as openSqlite, type Database } from 'sqlite';
import { getDatabase, initializeDatabase } from '../../../database';
import { seal } from '../secrets';
import { rows } from '../store';
import { pushConfig } from './config';
import { enable, writeOwned, type Watch } from './watchStore';

// This file runs in its own node:test process. Never accept a database URL or
// provider credentials inherited from the developer's environment.
it('a reverted SQLite commit cannot report a saved checkpoint after a retry', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'jarvi-mail-commit-'));
  let reader: Database | undefined;
  let unlock: Promise<void> | undefined;
  let initialized = false;
  try {
    for (const key of Object.keys(process.env)) {
      if (/^(MAIL_|GOOGLE_|OPENAI_|POSTHOG_|VITE_|REDIS_|STRIPE_|RESEND_|TWILIO_|DATABASE_URL|JARVI_EMIT_EXTERNAL_INTEGRATIONS)/
        .test(key)) delete process.env[key];
    }
    Object.assign(process.env, {
      NODE_ENV: 'test', DATABASE_URL: 'sqlite:' + join(folder, 'synthetic.sqlite'),
      MAIL_TOKEN_KEY: 'ab'.repeat(32), FRONTEND_URL: 'https://app.example.test',
      MAIL_GMAIL_CLIENT_ID: 'gmail-fixture', MAIL_GMAIL_CLIENT_SECRET: 'fixture',
      MAIL_GMAIL_REDIRECT_URI: 'https://backend.example.test/api/mail/gmail/callback',
      MAIL_GMAIL_PUSH_ENABLED: 'true', MAIL_GMAIL_PUSH_BUDGET_APPROVED: 'true',
      MAIL_GMAIL_PUSH_PROJECT: 'test-mail', MAIL_GMAIL_PUSH_TOPIC: 'test-events',
      MAIL_GMAIL_PUSH_SUBSCRIPTION: 'test-inbox', MAIL_GMAIL_PUSH_SERVICE_ID: '123456789012345678901',
      MAIL_GMAIL_PUSH_SERVICE_EMAIL: 'synthetic@test-mail.iam.gserviceaccount.com',
    });
    await initializeDatabase();
    initialized = true;
    const db = getDatabase();
    await db.exec('PRAGMA journal_mode=DELETE');
    const config = pushConfig();
    assert.ok(config);
    const user = 'synthetic-user';
    const id = '11111111-1111-4111-8111-111111111111';
    const account = 'synthetic-account';
    await rows("INSERT INTO users (id,name,email,password) VALUES ($1,$2,$3,'')",
      [user, user, 'ana@example.test']);
    const sealed = seal(config.mail, ['grant', user, id, account], {
      email: 'ana@example.test', refresh: 'fixture', bodyAccess: false,
    });
    await rows("INSERT INTO mail_connections (id,user_id,provider,account_key,sealed) VALUES ($1,$2,'gmail',$3,$4)",
      [id, user, account, sealed]);
    assert.equal(await enable(user, id, true, 1_000), true);
    await rows("UPDATE mail_gmail_watches SET lease='owned',lease_until=2000 WHERE connection_id=$1", [id]);
    const [watch] = await rows<Watch>('SELECT * FROM mail_gmail_watches WHERE connection_id=$1', [id]);

    // A SHARED reader lets the writer update but prevents COMMIT in the
    // rollback journal. The first attempt must roll back on SQLITE_BUSY.
    reader = await openSqlite(db.config);
    await reader.exec('BEGIN');
    await reader.get('SELECT generation FROM mail_gmail_watches WHERE connection_id=?', [id]);
    let current = 1_000;
    const observed: number[] = [];
    const clock = () => { observed.push(current); return current; };
    let timer: NodeJS.Timeout | undefined;
    try {
      const saved = await writeOwned(watch, clock, async query => {
        const result = await query('UPDATE mail_gmail_watches SET due_at=$1 ' +
          'WHERE generation=$2 AND lease=$3 RETURNING generation', [1_500, watch.generation, watch.lease]);
        timer = setTimeout(() => { current = 2_001; }, 25);
        // sqlite3's 1 s busy timeout lets the first COMMIT fail. Release the
        // reader during the retry so its read-only COMMIT can then succeed.
        unlock = delay(1_500).then(async () => {
          await reader?.exec('ROLLBACK');
          await reader?.close();
          reader = undefined;
        });
        return result;
      });
      await unlock;
      assert.equal(saved, false);
      assert.ok(observed.includes(1_000) && observed.includes(2_001), 'commit was retried after lease expiry');
    } finally {
      if (timer) clearTimeout(timer);
    }
    assert.equal((await rows<{ due_at: number }>('SELECT due_at FROM mail_gmail_watches WHERE connection_id=$1', [id]))[0].due_at,
      1_000);
  } finally {
    await unlock?.catch(() => {});
    await reader?.exec('ROLLBACK').catch(() => {});
    await reader?.close();
    if (initialized) await getDatabase().close();
    rmSync(folder, { recursive: true, force: true });
  }
});
