const fs = require('fs');
const path = require('path');
const { resolveConfig } = require('../config');
const { initDatabase, createDatabaseBackup } = require('../db');

async function main() {
  const config = resolveConfig();
  const db = initDatabase(config.dbPath);

  try {
    console.log('1. Membuat snapshot cadangan sebelum pembersihan...');
    const backupFile = await createDatabaseBackup(db, config.backupDir, config.maxBackups);
    console.log(`   Snapshot tersimpan di: ${backupFile}`);

    console.log('2. Membersihkan data transaksi SO, scan, master SKU, lokasi, dan staf non-master...');
    db.exec('BEGIN TRANSACTION;');
    try {
      db.exec('DELETE FROM so_results;');
      db.exec('DELETE FROM so_session_master_skus;');
      db.exec('DELETE FROM so_scans;');
      db.exec('DELETE FROM so_sessions;');
      db.exec('DELETE FROM location_skus;');
      db.exec('DELETE FROM locations;');
      db.exec("DELETE FROM users WHERE role != 'master';");

      // Reset auto-increment ID untuk tabel operasional
      db.exec(`
        DELETE FROM sqlite_sequence 
        WHERE name IN ('locations', 'location_skus', 'so_sessions', 'so_scans', 'so_session_master_skus', 'so_results');
      `);

      db.exec('COMMIT;');
      console.log('   Data berhasil dibersihkan.');
    } catch (e) {
      db.exec('ROLLBACK;');
      throw e;
    }

    console.log('3. Melakukan optimasi dan pembersihan storage SQLite (VACUUM)...');
    db.exec('VACUUM;');

    // Ringkasan
    const users = db.prepare('SELECT id, username, role FROM users').all();
    const locCount = db.prepare('SELECT COUNT(*) as c FROM locations').get().c;
    const skuCount = db.prepare('SELECT COUNT(*) as c FROM location_skus').get().c;
    const sessCount = db.prepare('SELECT COUNT(*) as c FROM so_sessions').get().c;

    console.log('\n--- STATUS DATABASE SETELAH PEMBERSIHAN ---');
    console.log(`Total User Aktif   : ${users.length} (${users.map(u => `${u.username} [${u.role}]`).join(', ')})`);
    console.log(`Total Master Lokasi: ${locCount}`);
    console.log(`Total Master SKU   : ${skuCount}`);
    console.log(`Total Sesi SO      : ${sessCount}`);
    console.log('Database sekarang BERSIH dan SIAP PAKAI untuk input master & audit baru!');
  } finally {
    db.close();
  }
}

main().catch((err) => {
  console.error('Gagal membersihkan data:', err);
  process.exit(1);
});
