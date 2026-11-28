const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

function resolveConfig(overrides = {}) {
  const rootDir = overrides.rootDir || path.resolve(__dirname, '..');
  const dataDir = overrides.dataDir || process.env.DATA_DIR || path.join(rootDir, 'data');
  const dbPath = overrides.dbPath || process.env.DB_PATH || path.join(dataDir, 'so_lokasi.sqlite');
  const backupDir = overrides.backupDir || process.env.BACKUP_DIR || path.join(dataDir, 'backups');

  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });

  let sessionSecret = overrides.sessionSecret || process.env.SESSION_SECRET;
  if (!sessionSecret) {
    const secretFile = path.join(dataDir, '.session-secret');
    if (fs.existsSync(secretFile)) {
      sessionSecret = fs.readFileSync(secretFile, 'utf8').trim();
    } else {
      sessionSecret = crypto.randomBytes(48).toString('hex');
      fs.writeFileSync(secretFile, sessionSecret, { mode: 0o600 });
    }
  }

  return {
    rootDir,
    dataDir,
    dbPath,
    backupDir,
    sessionSecret,
    port: Number(overrides.port ?? process.env.PORT ?? 3000),
    host: overrides.host || process.env.HOST || '0.0.0.0',
    sessionTtlMs: Number(overrides.sessionTtlMs ?? 12 * 60 * 60 * 1000), // 12 hours
    backupIntervalMs: Number(overrides.backupIntervalMs ?? 6 * 60 * 60 * 1000), // 6 hours
    maxBackups: Number(overrides.maxBackups ?? 14),
    loginMaxAttempts: Number(overrides.loginMaxAttempts ?? 5),
    loginLockDurationMs: Number(overrides.loginLockDurationMs ?? 5 * 60 * 1000), // 5 minutes
  };
}

module.exports = { resolveConfig };
