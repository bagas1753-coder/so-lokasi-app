const express = require('express');
const {
  verifyPassword,
  verifyDummyPassword,
  signSessionToken,
  LoginRateLimiter,
} = require('../security');
const { AppError } = require('../errors');
const { SESSION_COOKIE_NAME } = require('../middleware/authMiddleware');

function formatWaitDuration(ms) {
  const totalSec = Math.max(1, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins > 0 && secs > 0) return `${mins} menit ${secs} detik`;
  if (mins > 0) return `${mins} menit`;
  return `${secs} detik`;
}

function createAuthRoutes(db, config, authMiddleware) {
  const router = express.Router();
  const rateLimiter = new LoginRateLimiter({
    maxAttempts: config.loginMaxAttempts,
    lockDurationMs: config.loginLockDurationMs,
  });

  function setSessionCookie(req, res, token) {
    const isSecure = Boolean(req.secure || req.headers['x-forwarded-proto'] === 'https');
    res.cookie(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: isSecure,
      path: '/',
      maxAge: config.sessionTtlMs,
    });
  }

  router.post('/login', async (req, res, next) => {
    try {
    const username = String(req.body?.username ?? '').trim();
    const password = String(req.body?.password ?? '');
    let clientIp = '127.0.0.1';
    try {
      clientIp = req.ip || req.socket?.remoteAddress || '127.0.0.1';
    } catch {
      clientIp = '127.0.0.1';
    }

    if (!username || !password) {
      return next(new AppError(400, 'User dan password wajib diisi'));
    }

    const limitStatus = rateLimiter.check(clientIp, username);
    if (limitStatus.blocked) {
      return next(
        new AppError(
          429,
          `Terlalu banyak percobaan login gagal. Coba lagi dalam ${formatWaitDuration(
            limitStatus.remainingMs
          )}.`
        )
      );
    }

    const user = await db.get(
      'SELECT id, username, password_hash, role, created_at FROM users WHERE LOWER(username) = LOWER(?)',
      username
    );

    let passwordValid = false;
    if (user) {
      passwordValid = verifyPassword(password, user.password_hash);
    } else {
      verifyDummyPassword(password);
    }

    if (!user || !passwordValid) {
      const failResult = rateLimiter.recordFailure(clientIp, username);
      if (failResult.blocked) {
        return next(
          new AppError(
            429,
            `Terlalu banyak percobaan login gagal. Coba lagi dalam ${formatWaitDuration(
              failResult.remainingMs
            )}.`
          )
        );
      }
      return next(new AppError(401, 'User atau password salah'));
    }

    rateLimiter.reset(clientIp, username);

    const token = signSessionToken(
      {
        uid: user.id,
        role: user.role,
        exp: Date.now() + config.sessionTtlMs,
      },
      config.sessionSecret
    );
    setSessionCookie(req, res, token);

    return res.json({
      user: {
        id: user.id,
        username: user.username,
        role: user.role,
        createdAt: user.created_at,
      },
    });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/logout', (req, res) => {
    const isSecure = Boolean(req.secure || req.headers['x-forwarded-proto'] === 'https');
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      sameSite: 'lax',
      secure: isSecure,
      path: '/',
    });
    res.json({ ok: true });
  });

  router.get('/me', authMiddleware.authenticate, (req, res) => {
    res.json({ user: req.user });
  });

  return router;
}

module.exports = { createAuthRoutes };
