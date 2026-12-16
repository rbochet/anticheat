import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export function openDb(dir: string): DatabaseSync {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'anticheat.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS exams (
      id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL,
      instructions TEXT NOT NULL, subject TEXT NOT NULL,
      retention_days INTEGER NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS submissions (
      id INTEGER PRIMARY KEY,
      exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
      first_name TEXT NOT NULL, last_name TEXT NOT NULL, name_key TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'waiting', closed_by TEXT,
      joined_at INTEGER NOT NULL, begun_at INTEGER, submitted_at INTEGER,
      extra_minutes INTEGER NOT NULL DEFAULT 0,
      text TEXT NOT NULL DEFAULT '', last_seq INTEGER NOT NULL DEFAULT 0,
      last_t INTEGER NOT NULL DEFAULT 0, chain TEXT NOT NULL DEFAULT '',
      last_seen INTEGER NOT NULL DEFAULT 0, client_id TEXT NOT NULL DEFAULT '',
      takeover_until INTEGER NOT NULL DEFAULT 0, user_agent TEXT NOT NULL DEFAULT '',
      incidents INTEGER NOT NULL DEFAULT 0, report TEXT,
      UNIQUE (exam_id, name_key)
    );
    CREATE TABLE IF NOT EXISTS batches (
      id INTEGER PRIMARY KEY,
      submission_id INTEGER NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
      received_at INTEGER NOT NULL, payload TEXT NOT NULL, hash TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS batches_by_submission ON batches (submission_id, id);
    CREATE TABLE IF NOT EXISTS server_events (
      id INTEGER PRIMARY KEY,
      submission_id INTEGER NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
      t INTEGER NOT NULL, r TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS server_events_by_submission ON server_events (submission_id, id);
    CREATE TABLE IF NOT EXISTS admin_sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
  `);
  // Colonnes ajoutées après la première version.
  const columns = new Set((db.prepare('PRAGMA table_info(submissions)').all() as { name: string }[]).map((c) => c.name));
  for (const c of ['allow_menu', 'allow_spell', 'aids_ever']) {
    if (!columns.has(c)) db.exec(`ALTER TABLE submissions ADD COLUMN ${c} INTEGER NOT NULL DEFAULT 0; UPDATE submissions SET report = NULL`);
  }
  return db;
}

/** Exécute fn dans une transaction. */
export function tx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
