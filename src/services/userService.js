const { AppError } = require('../errors');
const { hashPassword } = require('../security');

const ALLOWED_MANAGEABLE_ROLES = new Set(['admin', 'staff']);

function listUsers(db) {
  return db
    .prepare(
      `SELECT id, username, role, created_at
       FROM users
       ORDER BY CASE role WHEN 'master' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, username ASC`
    )
    .all()
    .map((u) => ({
      id: u.id,
      username: u.username,
      role: u.role,
      createdAt: u.created_at,
    }));
}

function createUser(db, { username, password, role }) {
  const cleanUser = String(username ?? '').trim();
  const cleanPass = String(password ?? '');
  const cleanRole = String(role ?? '').trim().toLowerCase();

  if (!cleanUser) {
    throw new AppError(400, 'Username wajib diisi');
  }
  if (cleanPass.length < 8) {
    throw new AppError(400, 'Password minimal 8 karakter');
  }
  if (!ALLOWED_MANAGEABLE_ROLES.has(cleanRole)) {
    throw new AppError(400, 'Jabatan harus Admin atau Staff');
  }

  const existing = db
    .prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE')
    .get(cleanUser);
  if (existing) {
    throw new AppError(409, `User "${cleanUser}" sudah terdaftar`);
  }

  const passwordHash = hashPassword(cleanPass);
  const res = db
    .prepare('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)')
    .run(cleanUser, passwordHash, cleanRole);

  const created = db
    .prepare('SELECT id, username, role, created_at FROM users WHERE id = ?')
    .get(Number(res.lastInsertRowid));

  return {
    id: created.id,
    username: created.username,
    role: created.role,
    createdAt: created.created_at,
  };
}

function updateUser(db, { userId, password, role, actor }) {
  const target = db
    .prepare('SELECT id, username, role, created_at FROM users WHERE id = ?')
    .get(userId);

  if (!target) {
    throw new AppError(404, 'User tidak ditemukan');
  }

  const hasPasswordUpdate = password !== undefined && password !== null && password !== '';
  const hasRoleUpdate = role !== undefined && role !== null && String(role).trim() !== '';

  if (target.role === 'master') {
    if (actor.id !== target.id) {
      throw new AppError(403, 'Akun Master tidak dapat diubah oleh pengguna lain');
    }
    if (hasRoleUpdate && String(role).trim().toLowerCase() !== 'master') {
      throw new AppError(403, 'Jabatan akun Master tidak dapat diubah');
    }
  }

  let nextRole = target.role;
  if (hasRoleUpdate && target.role !== 'master') {
    const cleanRole = String(role).trim().toLowerCase();
    if (!ALLOWED_MANAGEABLE_ROLES.has(cleanRole)) {
      throw new AppError(400, 'Jabatan harus Admin atau Staff');
    }
    nextRole = cleanRole;
  }

  if (hasPasswordUpdate && String(password).length < 8) {
    throw new AppError(400, 'Password minimal 8 karakter');
  }

  if (!hasPasswordUpdate && nextRole === target.role) {
    throw new AppError(400, 'Tidak ada perubahan yang disimpan');
  }

  if (hasPasswordUpdate) {
    const passwordHash = hashPassword(String(password));
    db.prepare('UPDATE users SET password_hash = ?, role = ? WHERE id = ?').run(
      passwordHash,
      nextRole,
      userId
    );
  } else {
    db.prepare('UPDATE users SET role = ? WHERE id = ?').run(nextRole, userId);
  }

  const updated = db
    .prepare('SELECT id, username, role, created_at FROM users WHERE id = ?')
    .get(userId);

  return {
    id: updated.id,
    username: updated.username,
    role: updated.role,
    createdAt: updated.created_at,
  };
}

function deleteUser(db, { userId, actor }) {
  const target = db
    .prepare('SELECT id, username, role FROM users WHERE id = ?')
    .get(userId);

  if (!target) {
    throw new AppError(404, 'User tidak ditemukan');
  }
  if (target.role === 'master') {
    throw new AppError(403, 'Akun Master tidak dapat dihapus');
  }
  if (target.id === actor.id) {
    throw new AppError(400, 'Tidak dapat menghapus akun yang sedang digunakan');
  }

  const activeDraft = db
    .prepare("SELECT id FROM so_sessions WHERE user_id = ? AND status = 'draft' LIMIT 1")
    .get(userId);
  if (activeDraft) {
    throw new AppError(
      409,
      `User "${target.username}" masih memiliki sesi SO draft yang aktif. Selesaikan atau lepas kunci draft terlebih dahulu.`
    );
  }

  db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  return { deleted: true, username: target.username };
}

module.exports = {
  listUsers,
  createUser,
  updateUser,
  deleteUser,
};
