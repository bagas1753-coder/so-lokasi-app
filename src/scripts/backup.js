const { resolveConfig } = require('../config');
const { initDatabase, createDatabaseBackup } = require('../db');

async function main() {
  const config = resolveConfig();
  const db = initDatabase(config.dbPath);
  try {
    const backupFile = await createDatabaseBackup(db, config.backupDir, config.maxBackups);
    console.log(`Backup SQLite berhasil dibuat: ${backupFile}`);
  } finally {
    db.close();
  }
}

main().catch((err) => {
  console.error('Gagal membuat backup SQLite:', err);
  process.exit(1);
});
