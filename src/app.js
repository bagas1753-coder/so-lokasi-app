const express = require('express');
const path = require('path');
const { resolveConfig } = require('./config');
const { initDatabase } = require('./db');
const { AppError } = require('./errors');
const { createAuthMiddleware } = require('./middleware/authMiddleware');
const { createAuthRoutes } = require('./routes/authRoutes');
const { createUserRoutes } = require('./routes/userRoutes');
const { createMasterRoutes } = require('./routes/masterRoutes');
const { createSoRoutes } = require('./routes/soRoutes');
const { createReportRoutes } = require('./routes/reportRoutes');

function createApp(overrides = {}) {
  const config = resolveConfig(overrides);
  const db = overrides.db || initDatabase(config.dbPath);
  const authMiddleware = createAuthMiddleware(db, config);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(self)');
    next();
  });

  app.use(express.json({ limit: '5mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, time: new Date().toISOString() });
  });

  app.use('/api/auth', createAuthRoutes(db, config, authMiddleware));
  app.use('/api/users', createUserRoutes(db, authMiddleware));
  app.use('/api/master', createMasterRoutes(db, authMiddleware));
  app.use('/api/so', createSoRoutes(db, authMiddleware));
  app.use('/api/reports', createReportRoutes(db, authMiddleware));

  app.use('/api', (_req, _res, next) => {
    next(new AppError(404, 'Endpoint API tidak ditemukan'));
  });

  const html5QrcodePath = path.join(
    config.rootDir,
    'node_modules',
    'html5-qrcode',
    'html5-qrcode.min.js'
  );
  app.get('/vendor/html5-qrcode.min.js', (_req, res) => {
    res.sendFile(html5QrcodePath);
  });

  const publicDir = path.join(config.rootDir, 'public');
  app.get('/sw.js', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(publicDir, 'sw.js'));
  });

  app.use(
    express.static(publicDir, {
      index: false,
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('index.html') || filePath.endsWith('manifest.webmanifest')) {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    })
  );

  app.get('/{*splat}', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof AppError) {
      return res.status(err.status).json({
        error: err.message,
        ...err.extra,
      });
    }
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Format payload JSON tidak valid' });
    }
    console.error('Unhandled server error:', err);
    return res.status(500).json({ error: 'Terjadi kesalahan pada server' });
  });

  return { app, db, config };
}

module.exports = { createApp };
