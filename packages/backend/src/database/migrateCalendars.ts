import type { Pool } from 'pg';
import type { Database } from 'sqlite';

// Independent grants and cursors, but only one automatic export destination.
// Links deliberately survive disconnect (completed/deleted history and exports).
const schema = [
    `CREATE TABLE IF NOT EXISTS google_calendar_connections (
      user_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      google_subject TEXT,
      access_token TEXT NOT NULL,
      refresh_token TEXT NOT NULL,
      google_email TEXT,
      import_events BOOLEAN DEFAULT TRUE,
      export_tasks BOOLEAN DEFAULT TRUE,
      -- Google refused the refresh token (access revoked): the user must connect again
      needs_reconnect BOOLEAN DEFAULT FALSE,
      last_synced_at TEXT,
      last_sync_error TEXT,
      connected_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, connection_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );`,
    `CREATE TABLE IF NOT EXISTS google_calendar_links (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      direction TEXT NOT NULL,
      -- What was last copied across (the event for imports, the task for exports)
      fingerprint TEXT,
      -- A removal initiated by Jarvi can be undone, unlike a user's deletion in Google.
      export_state TEXT,
      -- The cancellation a pending confirmation PATCH was allowed to restore.
      restore_etag TEXT,
      -- Imports: the event's day (YYYY-MM-DD), to tell "cancelled" from "outside the window"
      event_date TEXT,
      -- Set when one side was deleted by the user: the pair is never recreated
      removed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (user_id, connection_id, event_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );`,

    // Shared by both directions, including connections with import disabled.
    `CREATE TABLE IF NOT EXISTS google_calendar_quota (
      user_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      connected_at TEXT NOT NULL,
      retry_at BIGINT NOT NULL,
      attempts INTEGER NOT NULL,
      PRIMARY KEY (user_id, connection_id),
      FOREIGN KEY (user_id, connection_id) REFERENCES google_calendar_connections(user_id, connection_id) ON DELETE CASCADE
    );`,

    // One primary calendar per connection. A pending import survives restarts.
    `CREATE TABLE IF NOT EXISTS google_calendar_imports (
      user_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      connected_at TEXT NOT NULL,
      full_run BOOLEAN NOT NULL DEFAULT FALSE,
      retry_event_ids TEXT,
      sync_token TEXT,
      window_key TEXT,
      revision BIGINT NOT NULL DEFAULT 0,
      due_at BIGINT,
      attempts INTEGER NOT NULL DEFAULT 0,
      lease_id TEXT,
      lease_until BIGINT NOT NULL DEFAULT 0,
      watch_due BIGINT NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, connection_id),
      FOREIGN KEY (user_id, connection_id) REFERENCES google_calendar_connections(user_id, connection_id) ON DELETE CASCADE
    );`,
    `CREATE TABLE IF NOT EXISTS google_calendar_import_pages (
      user_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      continuation TEXT NOT NULL,
      PRIMARY KEY (user_id, connection_id),
      FOREIGN KEY (user_id, connection_id) REFERENCES google_calendar_imports(user_id, connection_id) ON DELETE CASCADE
    );`,
    // Old and new channels can overlap while the replacement is being opened.
    `CREATE TABLE IF NOT EXISTS google_calendar_channels (
      channel_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      resource_id TEXT,
      expires_at BIGINT NOT NULL,
      last_message TEXT,
      FOREIGN KEY (user_id, connection_id) REFERENCES google_calendar_imports(user_id, connection_id) ON DELETE CASCADE
    );`,

    `CREATE TABLE IF NOT EXISTS google_calendar_history (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      account_key TEXT NOT NULL,
      connected_at TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      PRIMARY KEY (user_id, account_key)
    );`,
];

const indexes = [
    `CREATE INDEX IF NOT EXISTS idx_google_calendar_links_task ON google_calendar_links (task_id);`,
    `CREATE INDEX IF NOT EXISTS idx_google_calendar_imports_due ON google_calendar_imports (due_at);`,
    `CREATE INDEX IF NOT EXISTS idx_google_calendar_channels_user ON google_calendar_channels (user_id);`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_destination
       ON google_calendar_connections (user_id) WHERE COALESCE(export_tasks, TRUE) = TRUE;`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_subject
       ON google_calendar_connections (user_id, google_subject);`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_email
       ON google_calendar_connections (user_id, lower(trim(google_email)));`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_export_owner
       ON google_calendar_links (user_id, task_id) WHERE direction = 'export';`,
];

const tables = ['connections', 'links', 'quota', 'imports', 'import_pages', 'channels']
  .map(name => 'google_calendar_' + name);

// Both drivers can atomically replace the old single-owner keys. Copy named
// columns (older installs lack full_run/retry_event_ids), never decrypt tokens.
// The legacy namespace is local to a user, including any disconnected history.
export async function migrateCalendars(database: Pool | Database, postgres: boolean): Promise<void> {
  const client = postgres ? await (database as Pool).connect() : null;
  const sqlite = database as Database;
  const exec = async (sql: string) => client ? client.query(sql) : sqlite.exec(sql);
  async function columns(table: string): Promise<string[]> {
    const rows = client ? (await client.query(
      'SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1',
      [table],
    )).rows : await sqlite.all('SELECT name FROM pragma_table_info(?)', [table]);
    return rows.map((row: { name: string }) => row.name);
  }

  try {
    await exec(client ? 'BEGIN' : 'BEGIN IMMEDIATE');
    if (client) await exec("SELECT pg_advisory_xact_lock(hashtext('jarvi.calendar.migration'))");
    if (!(await columns('tasks')).includes('calendar_export')) {
      await exec('ALTER TABLE tasks ADD COLUMN calendar_export BOOLEAN NOT NULL DEFAULT TRUE');
    }
    const receipts = await columns('task_undo_receipts');
    if (receipts.length) {
      if (!receipts.includes('restore_until')) {
        await exec('ALTER TABLE task_undo_receipts ADD COLUMN restore_until BIGINT');
      }
      // The expiry worker polls the effective deadline. Pruning still uses
      // the original expiry index, independently of restore attempts.
      await exec(`CREATE INDEX IF NOT EXISTS idx_task_undo_cleanup
        ON task_undo_receipts ((COALESCE(restore_until, expires_at)))`);
    }
    const existing = await columns('google_calendar_connections');
    const legacy = existing.length > 0 && !existing.includes('connection_id');
    const old = new Map<string, string[]>();
    if (legacy) {
      for (const table of tables) {
        const names = await columns(table);
        if (!names.length) continue;
        old.set(table, names);
        await exec(`ALTER TABLE ${table} RENAME TO ${table}_single`);
      }
    }
    for (const query of schema) await exec(query);
    const linkColumns = await columns('google_calendar_links');
    if (!linkColumns.includes('export_state')) {
      await exec('ALTER TABLE google_calendar_links ADD COLUMN export_state TEXT');
    }
    if (!linkColumns.includes('restore_etag')) {
      await exec('ALTER TABLE google_calendar_links ADD COLUMN restore_etag TEXT');
    }
    for (const [table, names] of old) {
      const fields = (await columns(table)).filter(name => names.includes(name)).join(', ');
      await exec(`INSERT INTO ${table} (${fields}, connection_id)
                  SELECT ${fields}, 'legacy' FROM ${table}_single`);
    }
    for (const table of [...old.keys()].reverse()) await exec(`DROP TABLE ${table}_single`);
    // Old disconnects kept completed/deleted imports, but no Google identity.
    // Reserve that history for an explicit recovery instead of handing it to
    // the next account. Also cover databases already on the composite keys.
    await exec(`INSERT INTO google_calendar_history (user_id, account_key, connected_at, connection_id)
      SELECT l.user_id, 'unidentified', MAX(l.updated_at), 'legacy'
      FROM google_calendar_links l
      WHERE l.connection_id = 'legacy'
        AND NOT EXISTS (SELECT 1 FROM google_calendar_connections c
          WHERE c.user_id = l.user_id AND c.connection_id = 'legacy')
        AND NOT EXISTS (SELECT 1 FROM google_calendar_history h
          WHERE h.user_id = l.user_id AND h.connection_id = 'legacy')
      GROUP BY l.user_id`);
    for (const query of indexes) await exec(query);
    await exec('COMMIT');
  } catch (error) {
    await exec('ROLLBACK');
    throw error;
  } finally {
    client?.release();
  }
}
