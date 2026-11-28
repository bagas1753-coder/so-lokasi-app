const { DatabaseSync, backup } = require('node:sqlite');
const fs = require('fs');
const path = require('path');
const { hashPassword } = require('./security');

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('master', 'admin', 'staff')),
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS locations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  master_revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS location_skus (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  location_id INTEGER NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  UNIQUE(location_id, sku)
);

CREATE INDEX IF NOT EXISTS idx_location_skus_sku ON location_skus(sku);
CREATE INDEX IF NOT EXISTS idx_location_skus_location_id ON location_skus(location_id);

CREATE TABLE IF NOT EXISTS so_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  location_id INTEGER NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  officer_username TEXT NOT NULL DEFAULT '',
  master_revision INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK(status IN ('draft', 'selesai')),
  master_snapshot_at TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  finished_at TEXT
);

-- Enforce single active draft lock per location at database level
CREATE UNIQUE INDEX IF NOT EXISTS idx_so_sessions_active_draft
  ON so_sessions(location_id)
  WHERE status = 'draft';

CREATE INDEX IF NOT EXISTS idx_so_sessions_loc_status
  ON so_sessions(location_id, status, finished_at);

CREATE TABLE IF NOT EXISTS so_scans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES so_sessions(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  scanned_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  UNIQUE(session_id, sku)
);

CREATE INDEX IF NOT EXISTS idx_so_scans_session_id ON so_scans(session_id);

CREATE TABLE IF NOT EXISTS so_session_master_skus (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES so_sessions(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  UNIQUE(session_id, sku)
);

CREATE INDEX IF NOT EXISTS idx_so_session_master_skus_session
  ON so_session_master_skus(session_id);

CREATE TABLE IF NOT EXISTS so_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES so_sessions(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('sesuai', 'tidak_sesuai', 'tidak_ada')),
  expected_location TEXT
);

CREATE INDEX IF NOT EXISTS idx_so_results_session_status ON so_results(session_id, status);
`;

/**
 * Open SQLite database with WAL mode, foreign keys, schema migration, and Master seed.
 */
function initDatabase(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);

  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA_SQL);

  const sessionColumns = db.prepare('PRAGMA table_info(so_sessions)').all();
  if (!sessionColumns.some((column) => column.name === 'master_snapshot_at')) {
    db.exec(
      'ALTER TABLE so_sessions ADD COLUMN master_snapshot_at TEXT'
    );
  }
  const locationColumns = db.prepare('PRAGMA table_info(locations)').all();
  if (!locationColumns.some((column) => column.name === 'master_revision')) {
    db.exec(
      'ALTER TABLE locations ADD COLUMN master_revision INTEGER NOT NULL DEFAULT 0'
    );
  }
  if (!sessionColumns.some((column) => column.name === 'master_revision')) {
    db.exec(
      'ALTER TABLE so_sessions ADD COLUMN master_revision INTEGER NOT NULL DEFAULT 0'
    );
  }

  seedMasterAccount(db);
  return db;
}

/**
 * Seed the initial Master user (Bagas.kdy / 211096) directly, bypassing the 8-char rule.
 */
function seedMasterAccount(db) {
  const existing = db
    .prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE')
    .get('Bagas.kdy');
  if (!existing) {
    const hash = hashPassword('211096');
    db.prepare(
      'INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)'
    ).run('Bagas.kdy', hash, 'master');
  }
}

/**
 * Create a clean online SQLite backup using node:sqlite backup() and prune old snapshots.
 */
async function createDatabaseBackup(db, backupDir, maxBackups = 14) {
  fs.mkdirSync(backupDir, { recursive: true });
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(
    now.getHours()
  )}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  const destPath = path.join(backupDir, `so_lokasi_${stamp}.sqlite`);

  await backup(db, destPath);

  const files = fs
    .readdirSync(backupDir)
    .filter((f) => f.startsWith('so_lokasi_') && f.endsWith('.sqlite'))
    .sort()
    .reverse();

  for (const oldFile of files.slice(maxBackups)) {
    try {
      fs.unlinkSync(path.join(backupDir, oldFile));
    } catch {
      // ignore cleanup errors
    }
  }
  return destPath;
}

/**
 * Run a synchronous function inside a SQLite transaction (BEGIN IMMEDIATE ... COMMIT).
 */
function runInTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback errors
    }
    throw err;
  }
}

module.exports = {
  initDatabase,
  seedMasterAccount,
  createDatabaseBackup,
  runInTransaction,
};
