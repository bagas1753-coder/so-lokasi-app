const { DatabaseSync } = require('node:sqlite');
const { Pool } = require('pg');
const path = require('path');

const PG_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('master', 'admin', 'staff')),
  created_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS')
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users (LOWER(username));

CREATE TABLE IF NOT EXISTS locations (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL,
  master_revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS')
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_locations_code_lower ON locations (LOWER(code));

CREATE TABLE IF NOT EXISTS location_skus (
  id SERIAL PRIMARY KEY,
  location_id INTEGER NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS'),
  UNIQUE(location_id, sku)
);
CREATE INDEX IF NOT EXISTS idx_location_skus_sku ON location_skus(sku);
CREATE INDEX IF NOT EXISTS idx_location_skus_location_id ON location_skus(location_id);

CREATE TABLE IF NOT EXISTS so_sessions (
  id SERIAL PRIMARY KEY,
  location_id INTEGER NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  officer_username TEXT NOT NULL DEFAULT '',
  master_revision INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK(status IN ('draft', 'selesai')),
  master_snapshot_at TEXT,
  validated_at TEXT,
  validated_by TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS'),
  finished_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_so_sessions_active_draft
  ON so_sessions(location_id)
  WHERE status = 'draft';
CREATE INDEX IF NOT EXISTS idx_so_sessions_loc_status
  ON so_sessions(location_id, status, finished_at);

CREATE TABLE IF NOT EXISTS so_scans (
  id SERIAL PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES so_sessions(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  scanned_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS'),
  UNIQUE(session_id, sku)
);
CREATE INDEX IF NOT EXISTS idx_so_scans_session_id ON so_scans(session_id);

CREATE TABLE IF NOT EXISTS so_session_master_skus (
  id SERIAL PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES so_sessions(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  UNIQUE(session_id, sku)
);
CREATE INDEX IF NOT EXISTS idx_so_session_master_skus_session
  ON so_session_master_skus(session_id);

CREATE TABLE IF NOT EXISTS so_results (
  id SERIAL PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES so_sessions(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('sesuai', 'tidak_sesuai', 'tidak_ada')),
  expected_location TEXT,
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_so_results_session_status ON so_results(session_id, status);
`;

async function insertBatch(client, table, columns, rows, batchSize = 500) {
  if (rows.length === 0) return;
  for (let i = 0; i < rows.length; i += batchSize) {
    const chunk = rows.slice(i, i + batchSize);
    const values = [];
    const placeholders = chunk.map((row, rowIdx) => {
      const rowPlaceholders = columns.map((col, colIdx) => {
        values.push(row[col] ?? null);
        return `$${rowIdx * columns.length + colIdx + 1}`;
      });
      return `(${rowPlaceholders.join(', ')})`;
    });
    const sql = `INSERT INTO ${table} (${columns.join(', ')}) VALUES ${placeholders.join(', ')} ON CONFLICT DO NOTHING`;
    await client.query(sql, values);
  }
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('ERROR: DATABASE_URL environment variable is required.');
    process.exit(1);
  }

  const sqlitePath = path.resolve(__dirname, '../../data/so_lokasi.sqlite');
  console.log(`Reading SQLite from: ${sqlitePath}`);
  const sqlite = new DatabaseSync(sqlitePath, { readOnly: true });

  const pool = new Pool({
    connectionString: databaseUrl,
    ssl: { rejectUnauthorized: false },
  });

  const client = await pool.connect();
  try {
    console.log('Connected to PostgreSQL. Creating schema...');
    await client.query(PG_SCHEMA_SQL);

    const tables = [
      { name: 'users', cols: ['id', 'username', 'password_hash', 'role', 'created_at'] },
      { name: 'locations', cols: ['id', 'code', 'master_revision', 'created_at'] },
      { name: 'location_skus', cols: ['id', 'location_id', 'sku', 'created_by', 'created_at'] },
      {
        name: 'so_sessions',
        cols: [
          'id', 'location_id', 'user_id', 'officer_username', 'master_revision',
          'status', 'master_snapshot_at', 'validated_at', 'validated_by',
          'started_at', 'finished_at',
        ],
      },
      { name: 'so_scans', cols: ['id', 'session_id', 'sku', 'scanned_at'] },
      { name: 'so_session_master_skus', cols: ['id', 'session_id', 'sku'] },
      { name: 'so_results', cols: ['id', 'session_id', 'sku', 'status', 'expected_location', 'note'] },
    ];

    await client.query('BEGIN');
    for (const t of tables) {
      const rows = sqlite.prepare(`SELECT ${t.cols.join(', ')} FROM ${t.name}`).all();
      console.log(`Migrating ${t.name}: ${rows.length} rows...`);
      await insertBatch(client, t.name, t.cols, rows);
      await client.query(
        `SELECT setval(pg_get_serial_sequence($1, 'id'), COALESCE((SELECT MAX(id) FROM ${t.name}), 1), true)`,
        [t.name]
      );
    }
    await client.query('COMMIT');
    console.log('Migration completed successfully!');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Migration failed:', err);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
    sqlite.close();
  }
}

main();
