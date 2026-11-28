const fs = require('fs');
const http = require('http');
const https = require('https');
const { createApp } = require('./app');
const { createDatabaseBackup } = require('./db');

const { app, db, config } = createApp();

const sslCertPath = process.env.SSL_CERT_PATH;
const sslKeyPath = process.env.SSL_KEY_PATH;
const useHttps = Boolean(sslCertPath && sslKeyPath && fs.existsSync(sslCertPath) && fs.existsSync(sslKeyPath));

const server = useHttps
  ? https.createServer(
      {
        cert: fs.readFileSync(sslCertPath),
        key: fs.readFileSync(sslKeyPath),
      },
      app
    )
  : http.createServer(app);

let backupTimer = null;

server.listen(config.port, config.host, () => {
  const protocol = useHttps ? 'https' : 'http';
  console.log(`Aplikasi SO Lokasi berjalan di ${protocol}://localhost:${config.port}`);
  console.log(`Database SQLite: ${config.dbPath}`);

  if (config.backupIntervalMs > 0) {
    backupTimer = setInterval(() => {
      createDatabaseBackup(db, config.backupDir, config.maxBackups).catch((err) => {
        console.error('Gagal menjalankan backup berkala:', err);
      });
    }, config.backupIntervalMs);
    backupTimer.unref();
  }
});

function shutdown(signal) {
  console.log(`Menerima ${signal}, menutup server...`);
  if (backupTimer) clearInterval(backupTimer);
  server.close(() => {
    try {
      db.close();
    } catch {
      // ignore close errors
    }
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
