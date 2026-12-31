const { parseCookies, verifySessionToken } = require('../security');
const { AppError } = require('../errors');

const SESSION_COOKIE_NAME = 'so_session';

function createAuthMiddleware(db, config) {
  async function authenticate(req, _res, next) {
    try {
      const cookies = parseCookies(req.headers.cookie);
      const token = cookies[SESSION_COOKIE_NAME];
      const payload = verifySessionToken(token, config.sessionSecret);

      if (!payload) {
        return next(new AppError(401, 'Silakan login terlebih dahulu'));
      }

      const user = await db.get('SELECT id, username, role, created_at FROM users WHERE id = ?', payload.uid);

      if (!user) {
        return next(new AppError(401, 'Sesi tidak valid, silakan login ulang'));
      }

      req.user = {
        id: user.id,
        username: user.username,
        role: user.role,
        createdAt: user.created_at,
      };
      return next();
    } catch (err) {
      return next(err);
    }
  }

  function requireRole(...allowedRoles) {
    const allowed = new Set(allowedRoles);
    return (req, _res, next) => {
      if (!req.user) {
        return next(new AppError(401, 'Silakan login terlebih dahulu'));
      }
      if (!allowed.has(req.user.role)) {
        return next(new AppError(403, 'Anda tidak memiliki hak akses ke fitur ini'));
      }
      return next();
    };
  }

  return { authenticate, requireRole, SESSION_COOKIE_NAME };
}

module.exports = { createAuthMiddleware, SESSION_COOKIE_NAME };
