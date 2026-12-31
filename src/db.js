const { DatabaseSync, backup } = require('node:sqlite');
const { Pool } = require('pg');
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
  validated_at TEXT,
  validated_by TEXT NOT NULL DEFAULT '',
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
  expected_location TEXT,
  note TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_so_results_session_status ON so_results(session_id, status);
`;

function translateSqlForPg(sql) {
  let idx = 0;
  let out = sql.replace(/\?/g, () => `$${++idx}`);
  out = out.replace(/COLLATE\s+NOCASE/gi, '');
  out = out.replace(/datetime\(\s*'now'\s*,\s*'localtime'\s*\)/gi, "to_char(NOW() AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS')");
  if (/^\s*INSERT\s+OR\s+IGNORE\s+INTO\s+/i.test(out)) {
    out = out.replace(/^\s*INSERT\s+OR\s+IGNORE\s+INTO\s+/i, 'INSERT INTO ');
    if (!/ON\s+CONFLICT/i.test(out)) {
      out = `${out.trim().replace(/;$/, '')} ON CONFLICT DO NOTHING`;
    }
  }
  return out;
}

function wrapPgClient(client, poolOrNull) {
  const isPool = Boolean(poolOrNull);
  return {
    isPg: true,
    raw: client,
    async get(sql, ...params) {
      const res = await client.query(translateSqlForPg(sql), params);
      return res.rows[0];
    },
    async all(sql, ...params) {
      const res = await client.query(translateSqlForPg(sql), params);
      return res.rows;
    },
    async run(sql, ...params) {
      let pgSql = translateSqlForPg(sql).trim();
      const isInsert = /^\s*INSERT\s+/i.test(pgSql) && !/\bRETURNING\b/i.test(pgSql);
      if (isInsert) {
        pgSql = `${pgSql.replace(/;$/, '')} RETURNING id`;
      }
      const res = await client.query(pgSql, params);
      return {
        lastInsertRowid: res.rows[0]?.id ?? null,
        changes: res.rowCount ?? 0,
      };
    },
    async exec(sql) {
      await client.query(sql);
    },
    async transaction(fn) {
      if (!isPool) {
        return fn(this);
      }
      const txClient = await poolOrNull.connect();
      const tx = wrapPgClient(txClient, null);
      try {
        await txClient.query('BEGIN');
        const result = await fn(tx);
        await txClient.query('COMMIT');
        return result;
      } catch (err) {
        await txClient.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        txClient.release();
      }
    },
    close() {
      if (poolOrNull) {
        return poolOrNull.end();
      }
      return undefined;
    },
  };
}

function wrapSqliteDb(sqlite) {
  return {
    isPg: false,
    raw: sqlite,
    async get(sql, ...params) {
      return sqlite.prepare(sql).get(...params);
    },
    async all(sql, ...params) {
      return sqlite.prepare(sql).all(...params);
    },
    async run(sql, ...params) {
      return sqlite.prepare(sql).run(...params);
    },
    async exec(sql) {
      sqlite.exec(sql);
    },
    async transaction(fn) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(this);
        sqlite.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          sqlite.exec('ROLLBACK');
        } catch {
          // ignore rollback errors
        }
        throw err;
      }
    },
    close() {
      sqlite.close();
    },
  };
}

/**
 * Open PostgreSQL (when DATABASE_URL is set) or SQLite database with schema & Master seed.
 */
function initDatabase(dbPath, databaseUrl = process.env.DATABASE_URL) {
  if (databaseUrl) {
    const pool = new Pool({
      connectionString: databaseUrl,
      ssl: { rejectUnauthorized: false },
    });
    return wrapPgClient(pool, pool);
  }

  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const sqlite = new DatabaseSync(dbPath);

  sqlite.exec('PRAGMA journal_mode = WAL;');
  sqlite.exec('PRAGMA synchronous = NORMAL;');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  sqlite.exec('PRAGMA busy_timeout = 5000;');
  sqlite.exec(SCHEMA_SQL);

  const sessionColumns = sqlite.prepare('PRAGMA table_info(so_sessions)').all();
  if (!sessionColumns.some((column) => column.name === 'master_snapshot_at')) {
    sqlite.exec('ALTER TABLE so_sessions ADD COLUMN master_snapshot_at TEXT');
  }
  const locationColumns = sqlite.prepare('PRAGMA table_info(locations)').all();
  if (!locationColumns.some((column) => column.name === 'master_revision')) {
    sqlite.exec('ALTER TABLE locations ADD COLUMN master_revision INTEGER NOT NULL DEFAULT 0');
  }
  if (!sessionColumns.some((column) => column.name === 'master_revision')) {
    sqlite.exec('ALTER TABLE so_sessions ADD COLUMN master_revision INTEGER NOT NULL DEFAULT 0');
  }
  if (!sessionColumns.some((column) => column.name === 'validated_at')) {
    sqlite.exec('ALTER TABLE so_sessions ADD COLUMN validated_at TEXT');
  }
  if (!sessionColumns.some((column) => column.name === 'validated_by')) {
    sqlite.exec("ALTER TABLE so_sessions ADD COLUMN validated_by TEXT NOT NULL DEFAULT ''");
  }
  const resultColumns = sqlite.prepare('PRAGMA table_info(so_results)').all();
  if (!resultColumns.some((column) => column.name === 'note')) {
    sqlite.exec("ALTER TABLE so_results ADD COLUMN note TEXT NOT NULL DEFAULT ''");
  }

  seedMasterAccountSync(sqlite);
  return wrapSqliteDb(sqlite);
}

function seedMasterAccountSync(sqlite) {
  const existing = sqlite
    .prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE')
    .get('Bagas.kdy');
  if (!existing) {
    const hash = hashPassword('211096');
    sqlite
      .prepare('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)')
      .run('Bagas.kdy', hash, 'master');
  }
}

async function seedMasterAccount(db) {
  const existing = await db.get('SELECT id FROM users WHERE LOWER(username) = LOWER(?)', 'Bagas.kdy');
  if (!existing) {
    const hash = hashPassword('211096');
    await db.run('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)', 'Bagas.kdy', hash, 'master');
  }
}

/**
 * Create a clean online SQLite backup using node:sqlite backup() and prune old snapshots.
 */
async function createDatabaseBackup(db, backupDir, maxBackups = 14) {
  if (db.isPg) {
    return null;
  }
  const sqlite = db.raw || db;
  fs.mkdirSync(backupDir, { recursive: true });
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(
    now.getHours()
  )}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  const destPath = path.join(backupDir, `so_lokasi_${stamp}.sqlite`);

  await backup(sqlite, destPath);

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

async function runInTransaction(db, fn) {
  return db.transaction(fn);
}

module.exports = {
  initDatabase,
  seedMasterAccount,
  createDatabaseBackup,
  runInTransaction,
};
