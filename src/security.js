const crypto = require('crypto');

const ARGON2_PARAMS = {
  memory: 19456, // 19 MiB (OWASP recommended baseline)
  passes: 2,
  parallelism: 1,
  tagLength: 32,
};

const DUMMY_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

/**
 * Hash a plaintext password using Argon2id (Node.js native crypto).
 */
function hashPassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('Password tidak valid');
  }
  const nonce = crypto.randomBytes(16);
  const hash = crypto.argon2Sync('argon2id', {
    message: password,
    nonce,
    parallelism: ARGON2_PARAMS.parallelism,
    tagLength: ARGON2_PARAMS.tagLength,
    memory: ARGON2_PARAMS.memory,
    passes: ARGON2_PARAMS.passes,
  });

  const saltB64 = nonce.toString('base64').replace(/=+$/, '');
  const hashB64 = hash.toString('base64').replace(/=+$/, '');
  return `$argon2id$v=19$m=${ARGON2_PARAMS.memory},t=${ARGON2_PARAMS.passes},p=${ARGON2_PARAMS.parallelism}$${saltB64}$${hashB64}`;
}

/**
 * Verify a plaintext password against an encoded Argon2id PHC string.
 */
function verifyPassword(password, encodedHash) {
  try {
    const parts = String(encodedHash).split('$');
    if (parts.length !== 6 || parts[1] !== 'argon2id') {
      return false;
    }
    const paramParts = Object.fromEntries(
      parts[3].split(',').map((kv) => {
        const [k, v] = kv.split('=');
        return [k, Number(v)];
      })
    );
    const nonce = Buffer.from(parts[4], 'base64');
    const expected = Buffer.from(parts[5], 'base64');

    const derived = crypto.argon2Sync('argon2id', {
      message: String(password),
      nonce,
      parallelism: paramParts.p,
      tagLength: expected.length,
      memory: paramParts.m,
      passes: paramParts.t,
    });

    if (derived.length !== expected.length) {
      return false;
    }
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/**
 * Perform constant-time dummy verification when a username is not found.
 */
function verifyDummyPassword(password) {
  return verifyPassword(password, DUMMY_HASH);
}

/**
 * Sign a session payload into a compact HMAC-SHA256 token.
 */
function signSessionToken(payload, secret) {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', secret)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${signature}`;
}

/**
 * Verify and decode a signed session token. Returns null if invalid or expired.
 */
function verifySessionToken(token, secret) {
  if (!token || typeof token !== 'string') return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;

  const encoded = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload || typeof payload.uid !== 'number' || typeof payload.exp !== 'number') {
      return null;
    }
    if (Date.now() > payload.exp) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

/**
 * Parse Cookie header into a key-value map.
 */
function parseCookies(cookieHeader) {
  const result = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return result;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

/**
 * In-memory login attempt limiter: locks after maxAttempts failed tries for lockDurationMs.
 */
class LoginRateLimiter {
  constructor({ maxAttempts = 5, lockDurationMs = 5 * 60 * 1000 } = {}) {
    this.maxAttempts = maxAttempts;
    this.lockDurationMs = lockDurationMs;
    this.records = new Map();
  }

  _key(ip, username) {
    return `${ip || 'unknown'}::${String(username || '').trim().toLowerCase()}`;
  }

  check(ip, username) {
    const key = this._key(ip, username);
    const entry = this.records.get(key);
    if (!entry) return { blocked: false, remainingMs: 0 };

    const now = Date.now();
    if (entry.lockedUntil && now < entry.lockedUntil) {
      return { blocked: true, remainingMs: entry.lockedUntil - now };
    }
    if (entry.lockedUntil && now >= entry.lockedUntil) {
      this.records.delete(key);
    }
    return { blocked: false, remainingMs: 0 };
  }

  recordFailure(ip, username) {
    const key = this._key(ip, username);
    const now = Date.now();
    let entry = this.records.get(key);
    if (!entry || (entry.lockedUntil && now >= entry.lockedUntil)) {
      entry = { count: 0, lockedUntil: 0 };
    }
    entry.count += 1;
    if (entry.count >= this.maxAttempts) {
      entry.lockedUntil = now + this.lockDurationMs;
    }
    this.records.set(key, entry);
    return {
      attempts: entry.count,
      blocked: entry.lockedUntil > now,
      remainingMs: Math.max(0, entry.lockedUntil - now),
    };
  }

  reset(ip, username) {
    this.records.delete(this._key(ip, username));
  }
}

module.exports = {
  hashPassword,
  verifyPassword,
  verifyDummyPassword,
  signSessionToken,
  verifySessionToken,
  parseCookies,
  LoginRateLimiter,
};
