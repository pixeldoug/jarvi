import assert from 'node:assert/strict';
import { it } from 'node:test';
import { open } from 'sqlite';
import sqlite3 from 'sqlite3';
import { migrateCalendars } from './migrateCalendars';

it('atomically upgrades legacy calendar data, including partial imports and disconnected history', async () => {
  const db = await open({ filename: ':memory:', driver: sqlite3.Database });
  try {
    await db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE users (id TEXT PRIMARY KEY);
      INSERT INTO users VALUES ('ana'), ('bia');
      CREATE TABLE tasks (id TEXT PRIMARY KEY);
      INSERT INTO tasks VALUES ('task');
      CREATE TABLE task_undo_receipts (user_id TEXT, task_id TEXT, digest TEXT, expires_at BIGINT);
      INSERT INTO task_undo_receipts VALUES ('ana','old-task','old-digest',1234);
      CREATE TABLE google_calendar_connections (
        user_id TEXT PRIMARY KEY, google_email TEXT, access_token TEXT, refresh_token TEXT,
        connected_at TEXT, updated_at TEXT, import_events BOOLEAN, export_tasks BOOLEAN
      );
      INSERT INTO google_calendar_connections VALUES ('ana','a@test','v1.access','v1.refresh','grant','now',TRUE,FALSE);
      CREATE TABLE google_calendar_links (
        id TEXT PRIMARY KEY, user_id TEXT, task_id TEXT, event_id TEXT, direction TEXT,
        fingerprint TEXT, removed_at TEXT, created_at TEXT, updated_at TEXT, UNIQUE(user_id,event_id)
      );
      INSERT INTO google_calendar_links VALUES ('link','ana','task','remote','export','sent',NULL,'then','now'),
        ('deleted','bia','missing','remote','import','seen','removed','then','now');
      CREATE TABLE google_calendar_imports (
        user_id TEXT PRIMARY KEY REFERENCES google_calendar_connections(user_id), connected_at TEXT,
        sync_token TEXT, revision BIGINT
      );
      INSERT INTO google_calendar_imports VALUES ('ana','grant','cursor',7);
      CREATE TABLE google_calendar_import_pages (
        user_id TEXT PRIMARY KEY REFERENCES google_calendar_imports(user_id), continuation TEXT
      );
      INSERT INTO google_calendar_import_pages VALUES ('ana','page');
      CREATE TABLE google_calendar_channels (
        channel_id TEXT PRIMARY KEY, user_id TEXT REFERENCES google_calendar_imports(user_id),
        token_hash TEXT, expires_at BIGINT
      );
      INSERT INTO google_calendar_channels VALUES ('channel','ana','hash',123);
      CREATE TABLE google_calendar_quota (user_id TEXT PRIMARY KEY, connected_at TEXT, retry_at BIGINT, attempts INTEGER);
      INSERT INTO google_calendar_quota VALUES ('ana','grant',100,3);
    `);
    // Simulate an error after copying the tables. Original data remains usable.
    await db.exec("INSERT INTO google_calendar_links VALUES ('conflict','ana','task','another','export','sent',NULL,'then','now')");
    await assert.rejects(migrateCalendars(db, false), /UNIQUE/);
    assert.equal((await db.get('SELECT sync_token FROM google_calendar_imports')).sync_token, 'cursor');
    assert.equal((await db.get("SELECT COUNT(*) AS n FROM pragma_table_info('tasks') WHERE name = 'calendar_export'")).n, 0);
    await db.exec("DELETE FROM google_calendar_links WHERE id = 'conflict'");
    await migrateCalendars(db, false);
    await migrateCalendars(db, false);
    assert.deepEqual(await db.get('SELECT digest, expires_at, restore_until FROM task_undo_receipts'), {
      digest: 'old-digest', expires_at: 1234, restore_until: null,
    });
    assert.deepEqual(await db.all('PRAGMA foreign_key_check'), []);
    assert.deepEqual(await db.get(`SELECT connection_id, access_token, refresh_token, export_tasks, sync_token,
      revision, full_run, continuation, token_hash, q.attempts AS quota_attempts FROM google_calendar_connections
      JOIN google_calendar_imports USING(user_id, connection_id, connected_at)
      JOIN google_calendar_import_pages USING(user_id, connection_id)
      JOIN google_calendar_channels USING(user_id, connection_id)
      JOIN google_calendar_quota q USING(user_id, connection_id, connected_at)`), {
      connection_id: 'legacy', access_token: 'v1.access', refresh_token: 'v1.refresh', export_tasks: 0,
      sync_token: 'cursor', revision: 7, full_run: 0, continuation: 'page', token_hash: 'hash', quota_attempts: 3,
    });
    assert.equal((await db.get("SELECT removed_at FROM google_calendar_links WHERE user_id='bia'")).removed_at, 'removed');
    assert.deepEqual(await db.all('SELECT * FROM google_calendar_history'), [
      { user_id: 'bia', account_key: 'unidentified', connected_at: 'now', connection_id: 'legacy' },
    ]);
    assert.equal((await db.get("SELECT fingerprint FROM google_calendar_links WHERE user_id='ana'")).fingerprint, 'sent');
    assert.equal((await db.get('SELECT calendar_export FROM tasks')).calendar_export, 1);

    // Upgrade an existing multi-account database as well as the single-account schema.
    await db.exec('ALTER TABLE google_calendar_links DROP COLUMN export_state');
    await db.exec('ALTER TABLE google_calendar_links DROP COLUMN restore_etag');
    await migrateCalendars(db, false);
    assert.deepEqual(await db.get("SELECT fingerprint, export_state, restore_etag FROM google_calendar_links WHERE id='link'"),
      { fingerprint: 'sent', export_state: null, restore_etag: null });
    await db.run("UPDATE google_calendar_links SET fingerprint = NULL, export_state = 'deleting' WHERE id='link'");
    await migrateCalendars(db, false);
    assert.equal((await db.get("SELECT export_state FROM google_calendar_links WHERE id='link'")).export_state, 'deleting');
    await db.run("UPDATE google_calendar_links SET export_state = 'restoring', restore_etag = 'v1' WHERE id='link'");
    await migrateCalendars(db, false);
    assert.deepEqual(await db.get("SELECT export_state, restore_etag FROM google_calendar_links WHERE id='link'"),
      { export_state: 'restoring', restore_etag: 'v1' });
  } finally {
    await db.close();
  }
});
