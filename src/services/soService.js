const { AppError } = require('../errors');
const { runInTransaction } = require('../db');
const { normalizeSku } = require('../sku');

/**
 * List locations with SO status: Belum SO, Sedang SO (draft lock), or Sudah SO (last finished date).
 */
async function listSoLocations(db, { search = '', currentUserId }) {
  const q = String(search ?? '').trim();

  const rows = await db.all(
    `SELECT
       l.id,
       l.code,
       l.master_revision,
       (SELECT COUNT(*) FROM location_skus ls WHERE ls.location_id = l.id) AS master_sku_count,
       d.id AS draft_session_id,
       d.user_id AS draft_user_id,
       du.username AS draft_username,
       d.started_at AS draft_started_at,
       (SELECT COUNT(*) FROM so_scans sc WHERE sc.session_id = d.id) AS draft_scan_count,
       f.id AS last_session_id,
       f.finished_at AS last_finished_at,
       f.master_revision AS last_master_revision,
       fu.username AS last_username
     FROM locations l
     LEFT JOIN so_sessions d
       ON d.location_id = l.id AND d.status = 'draft'
     LEFT JOIN users du
       ON du.id = d.user_id
     LEFT JOIN so_sessions f
       ON f.id = (
         SELECT s2.id
         FROM so_sessions s2
         WHERE s2.location_id = l.id AND s2.status = 'selesai'
         ORDER BY s2.finished_at DESC, s2.id DESC
         LIMIT 1
       )
     LEFT JOIN users fu
       ON fu.id = f.user_id
     WHERE (? = '' OR LOWER(l.code) LIKE LOWER(?))
       AND NOT EXISTS (
         SELECT 1
         FROM so_sessions completed
         WHERE completed.location_id = l.id
           AND completed.status = 'selesai'
           AND completed.master_revision = l.master_revision
       )
     ORDER BY l.code ASC`,
    q,
    `%${q}%`
  );

  // Also ensure fallback to officer_username if user was later deleted
  const fallbackRows = await db.all(
    `SELECT id, officer_username FROM so_sessions WHERE id IN (
       SELECT id FROM so_sessions WHERE status = 'selesai' OR status = 'draft'
     )`
  );
  const officerFallback = new Map(fallbackRows.map((x) => [x.id, x.officer_username]));

  return rows.map((r) => {
    const hasDraft = r.draft_session_id !== null;
    const hasFinished =
      r.last_session_id !== null &&
      r.last_master_revision === r.master_revision;
    let status = 'belum';
    if (hasDraft) status = 'draft';
    else if (hasFinished) status = 'selesai';

    return {
      id: r.id,
      code: r.code,
      masterSkuCount: Number(r.master_sku_count),
      status,
      activeDraft: hasDraft
        ? {
            sessionId: r.draft_session_id,
            userId: r.draft_user_id,
            username: r.draft_username || officerFallback.get(r.draft_session_id) || 'Petugas',
            startedAt: r.draft_started_at,
            scanCount: Number(r.draft_scan_count),
            isMine: r.draft_user_id === currentUserId,
          }
        : null,
      lastFinished: hasFinished
        ? {
            sessionId: r.last_session_id,
            finishedAt: r.last_finished_at,
            username: r.last_username || officerFallback.get(r.last_session_id) || 'Petugas',
          }
        : null,
    };
  });
}

async function ensureSessionMasterSnapshot(db, sessionId, locationId) {
  const session = await db.get(
    'SELECT master_snapshot_at FROM so_sessions WHERE id = ?',
    sessionId
  );
  if (!session || session.master_snapshot_at) return;

  return runInTransaction(db, async (tx) => {
    const recheck = await tx.get(
      'SELECT master_snapshot_at FROM so_sessions WHERE id = ?',
      sessionId
    );
    if (recheck?.master_snapshot_at) return;

    await tx.run('DELETE FROM so_session_master_skus WHERE session_id = ?', sessionId);

    const masterRows = await tx.all(
      'SELECT sku FROM location_skus WHERE location_id = ? ORDER BY id ASC',
      locationId
    );
    for (const row of masterRows) {
      await tx.run(
        'INSERT OR IGNORE INTO so_session_master_skus (session_id, sku) VALUES (?, ?)',
        sessionId,
        row.sku
      );
    }

    await tx.run(
      "UPDATE so_sessions SET master_snapshot_at = datetime('now', 'localtime') WHERE id = ?",
      sessionId
    );
  });
}

async function buildSessionPayload(db, sessionRow) {
  const scans = await db.all(
    'SELECT id, sku, scanned_at FROM so_scans WHERE session_id = ? ORDER BY id ASC',
    sessionRow.id
  );

  await ensureSessionMasterSnapshot(db, sessionRow.id, sessionRow.location_id);

  const masterCountRow = await db.get(
    'SELECT COUNT(*) AS cnt FROM so_session_master_skus WHERE session_id = ?',
    sessionRow.id
  );

  return {
    id: sessionRow.id,
    locationId: sessionRow.location_id,
    locationCode: sessionRow.location_code,
    userId: sessionRow.user_id,
    username: sessionRow.username,
    status: sessionRow.status,
    startedAt: sessionRow.started_at,
    finishedAt: sessionRow.finished_at,
    masterSkuCount: Number(masterCountRow.cnt),
    scans: scans.map((s, idx) => ({
      seq: idx + 1,
      id: s.id,
      sku: s.sku,
      scannedAt: s.scanned_at,
    })),
  };
}

/**
 * Start a new draft SO session for a location, or resume the current user's existing draft.
 * Blocks concurrent users with 409 Conflict (location lock).
 */
async function openOrResumeSession(db, { locationId, userId }) {
  const loc = await db.get('SELECT id, code, master_revision FROM locations WHERE id = ?', locationId);
  if (!loc) {
    throw new AppError(404, 'Lokasi tidak ditemukan');
  }

  let sessionId;
  try {
    sessionId = await runInTransaction(db, async (tx) => {
      const existingDraft = await tx.get(
        `SELECT s.id, s.user_id, s.master_revision, u.username
         FROM so_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.location_id = ? AND s.status = 'draft'`,
        locationId
      );

      if (existingDraft) {
        if (existingDraft.master_revision !== loc.master_revision) {
          await tx.run(
            "DELETE FROM so_sessions WHERE location_id = ? AND status = 'draft'",
            locationId
          );
        } else {
          if (existingDraft.user_id !== userId) {
            throw new AppError(
              409,
              `Lokasi ${loc.code} sedang dikunci untuk SO oleh ${existingDraft.username}. Tunggu hingga sesi selesai disimpan.`
            );
          }
          return existingDraft.id;
        }
      }

      const completed = await tx.get(
        `SELECT id FROM so_sessions
         WHERE location_id = ? AND status = 'selesai' AND master_revision = ?
         LIMIT 1`,
        locationId,
        loc.master_revision
      );
      if (completed) {
        throw new AppError(
          409,
          `Lokasi ${loc.code} sudah selesai SO pada siklus ini. Input ulang lokasi dan SKU master untuk memulai SO baru.`
        );
      }

      const userRow = await tx.get('SELECT username FROM users WHERE id = ?', userId);
      const officerUsername = userRow ? userRow.username : '';

      const insertRes = await tx.run(
        `INSERT INTO so_sessions (location_id, user_id, officer_username, master_revision, status)
         VALUES (?, ?, ?, ?, 'draft')`,
        locationId,
        userId,
        officerUsername,
        loc.master_revision
      );
      return Number(insertRes.lastInsertRowid);
    });
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (err.code === '23505' || String(err.message || '').includes('UNIQUE constraint failed')) {
      throw new AppError(
        409,
        `Lokasi ${loc.code} sedang dibuka oleh petugas lain.`
      );
    }
    throw err;
  }

  const fullRow = await db.get(
    `SELECT s.*, l.code AS location_code, COALESCE(u.username, s.officer_username, 'Petugas') AS username
     FROM so_sessions s
     JOIN locations l ON l.id = s.location_id
     LEFT JOIN users u ON u.id = s.user_id
     WHERE s.id = ?`,
    sessionId
  );

  return buildSessionPayload(db, fullRow);
}

/**
 * Fetch an active draft session for the owner.
 */
async function getSession(db, { sessionId, userId }) {
  const row = await db.get(
    `SELECT s.*, l.code AS location_code, COALESCE(u.username, s.officer_username, 'Petugas') AS username
     FROM so_sessions s
     JOIN locations l ON l.id = s.location_id
     LEFT JOIN users u ON u.id = s.user_id
     WHERE s.id = ?`,
    sessionId
  );

  if (!row) {
    throw new AppError(404, 'Sesi SO tidak ditemukan');
  }
  if (row.status === 'draft' && row.user_id !== userId) {
    throw new AppError(
      409,
      `Lokasi ${row.location_code} sedang dalam proses SO oleh ${row.username}`
    );
  }

  return buildSessionPayload(db, row);
}

/**
 * Record a scanned SKU into an active draft session. Rejects duplicate scans in the same session.
 */
async function addScan(db, { sessionId, sku, userId }) {
  const cleanedSku = normalizeSku(sku);
  if (!cleanedSku) {
    throw new AppError(400, 'SKU tidak boleh kosong');
  }

  const session = await db.get(
    `SELECT s.id, s.user_id, s.status, l.code AS location_code, u.username
     FROM so_sessions s
     JOIN locations l ON l.id = s.location_id
     JOIN users u ON u.id = s.user_id
     WHERE s.id = ?`,
    sessionId
  );

  if (!session) {
    throw new AppError(404, 'Sesi SO tidak ditemukan');
  }
  if (session.status !== 'draft') {
    throw new AppError(400, 'Sesi SO sudah selesai dan tidak dapat diubah');
  }
  if (session.user_id !== userId) {
    throw new AppError(
      403,
      `Sesi SO lokasi ${session.location_code} sedang dimiliki oleh ${session.username}`
    );
  }

  try {
    const insertRes = await db.run(
      'INSERT INTO so_scans (session_id, sku) VALUES (?, ?)',
      sessionId,
      cleanedSku
    );

    const newScan = await db.get(
      'SELECT id, sku, scanned_at FROM so_scans WHERE id = ?',
      Number(insertRes.lastInsertRowid)
    );

    const countRow = await db.get(
      'SELECT COUNT(*) AS cnt FROM so_scans WHERE session_id = ?',
      sessionId
    );

    const total = Number(countRow.cnt);
    return {
      scan: {
        seq: total,
        id: newScan.id,
        sku: newScan.sku,
        scannedAt: newScan.scanned_at,
      },
      totalScans: total,
    };
  } catch (err) {
    if (err.code === '23505' || String(err.message || '').includes('UNIQUE constraint failed')) {
      const existingScan = await db.get(
        'SELECT id, sku, scanned_at FROM so_scans WHERE session_id = ? AND sku = ?',
        sessionId,
        cleanedSku
      );
      throw new AppError(409, `SKU "${cleanedSku}" sudah di-scan (duplikat)`, {
        duplicate: true,
        existingScan,
      });
    }
    throw err;
  }
}

/**
 * Remove an accidentally scanned SKU before final save.
 */
async function deleteScan(db, { sessionId, scanId, userId }) {
  const session = await db.get('SELECT id, user_id, status FROM so_sessions WHERE id = ?', sessionId);

  if (!session) {
    throw new AppError(404, 'Sesi SO tidak ditemukan');
  }
  if (session.status !== 'draft') {
    throw new AppError(400, 'Sesi SO sudah selesai dan tidak dapat diubah');
  }
  if (session.user_id !== userId) {
    throw new AppError(403, 'Anda tidak berhak mengubah sesi SO petugas lain');
  }

  const res = await db.run('DELETE FROM so_scans WHERE id = ? AND session_id = ?', scanId, sessionId);

  if (res.changes === 0) {
    throw new AppError(404, 'Item scan tidak ditemukan');
  }

  const countRow = await db.get('SELECT COUNT(*) AS cnt FROM so_scans WHERE session_id = ?', sessionId);

  return { deleted: true, totalScans: Number(countRow.cnt) };
}

/**
 * Release an abandoned draft lock:
 * - Owner can cancel only if 0 scans exist (e.g., opened wrong location).
 * - Admin/Master can force-release any stuck draft lock if a staff member is unavailable.
 */
async function releaseDraftSession(db, { sessionId, actor }) {
  const session = await db.get(
    `SELECT s.id, s.user_id, s.status, l.code AS location_code
     FROM so_sessions s
     JOIN locations l ON l.id = s.location_id
     WHERE s.id = ?`,
    sessionId
  );

  if (!session) {
    throw new AppError(404, 'Sesi SO tidak ditemukan');
  }
  if (session.status !== 'draft') {
    throw new AppError(400, 'Hanya sesi draft yang dapat dilepas');
  }

  const scanCountRow = await db.get(
    'SELECT COUNT(*) AS cnt FROM so_scans WHERE session_id = ?',
    sessionId
  );
  const scanCount = Number(scanCountRow.cnt);

  const isPrivileged = actor.role === 'master' || actor.role === 'admin';
  const isEmptyOwnerCancel = session.user_id === actor.id && scanCount === 0;

  if (!isPrivileged && !isEmptyOwnerCancel) {
    throw new AppError(
      403,
      'Sesi yang sudah memiliki scan harus diselesaikan dengan Save atau dilepas oleh Admin/Master'
    );
  }

  await db.run('DELETE FROM so_sessions WHERE id = ? AND status = ?', sessionId, 'draft');
  return { released: true, locationCode: session.location_code };
}

/**
 * Finalize SO session atomically: compare scanned SKUs against master location SKUs,
 * materialize so_results, and mark session status as 'selesai'.
 */
async function finishSession(db, { sessionId, userId }) {
  return runInTransaction(db, async (tx) => {
    const session = await tx.get(
      `SELECT s.id, s.location_id, s.user_id, s.status, s.master_snapshot_at, l.code AS location_code
       FROM so_sessions s
       JOIN locations l ON l.id = s.location_id
       WHERE s.id = ?`,
      sessionId
    );

    if (!session) {
      throw new AppError(404, 'Sesi SO tidak ditemukan');
    }
    if (session.status !== 'draft') {
      throw new AppError(400, 'Sesi SO sudah selesai sebelumnya');
    }
    if (session.user_id !== userId) {
      throw new AppError(403, 'Hanya petugas yang membuka sesi ini yang dapat menyelesaikannya');
    }

    const scannedRows = await tx.all(
      'SELECT sku FROM so_scans WHERE session_id = ? ORDER BY id ASC',
      sessionId
    );
    const scannedSet = new Set(scannedRows.map((r) => normalizeSku(r.sku)).filter(Boolean));

    if (!session.master_snapshot_at) {
      const masterAtStart = await tx.all(
        'SELECT sku FROM location_skus WHERE location_id = ? ORDER BY id ASC',
        session.location_id
      );
      for (const row of masterAtStart) {
        await tx.run(
          'INSERT OR IGNORE INTO so_session_master_skus (session_id, sku) VALUES (?, ?)',
          sessionId,
          row.sku
        );
      }
      await tx.run(
        "UPDATE so_sessions SET master_snapshot_at = datetime('now', 'localtime') WHERE id = ?",
        sessionId
      );
    }
    const masterRows = await tx.all(
      'SELECT sku FROM so_session_master_skus WHERE session_id = ? ORDER BY id ASC',
      sessionId
    );
    const masterSet = new Set(masterRows.map((r) => normalizeSku(r.sku)).filter(Boolean));

    let sesuaiCount = 0;
    let tidakSesuaiCount = 0;
    let tidakAdaCount = 0;

    for (const sku of scannedSet) {
      if (masterSet.has(sku)) {
        await tx.run(
          'INSERT INTO so_results (session_id, sku, status, expected_location) VALUES (?, ?, ?, ?)',
          sessionId,
          sku,
          'sesuai',
          null
        );
        sesuaiCount += 1;
      } else {
        const otherLocRows = await tx.all(
          `SELECT l.code
           FROM location_skus ls
           JOIN locations l ON l.id = ls.location_id
           WHERE ls.sku = ? AND ls.location_id != ?
           ORDER BY l.code ASC`,
          sku,
          session.location_id
        );
        const otherLocs = otherLocRows.map((r) => r.code);
        const expectedLoc = otherLocs.length > 0 ? otherLocs.join(', ') : null;
        await tx.run(
          'INSERT INTO so_results (session_id, sku, status, expected_location) VALUES (?, ?, ?, ?)',
          sessionId,
          sku,
          'tidak_sesuai',
          expectedLoc
        );
        tidakSesuaiCount += 1;
      }
    }

    for (const sku of masterSet) {
      if (!scannedSet.has(sku)) {
        await tx.run(
          'INSERT INTO so_results (session_id, sku, status, expected_location) VALUES (?, ?, ?, ?)',
          sessionId,
          sku,
          'tidak_ada',
          null
        );
        tidakAdaCount += 1;
      }
    }

    await tx.run(
      `UPDATE so_sessions
       SET status = 'selesai', finished_at = datetime('now', 'localtime')
       WHERE id = ?`,
      sessionId
    );

    const updated = await tx.get('SELECT finished_at FROM so_sessions WHERE id = ?', sessionId);

    return {
      sessionId,
      locationId: session.location_id,
      locationCode: session.location_code,
      status: 'selesai',
      finishedAt: updated.finished_at,
      summary: {
        sesuai: sesuaiCount,
        tidakSesuai: tidakSesuaiCount,
        tidakAda: tidakAdaCount,
        totalScanned: scannedSet.size,
        totalMaster: masterSet.size,
      },
    };
  });
}

module.exports = {
  listSoLocations,
  openOrResumeSession,
  getSession,
  addScan,
  deleteScan,
  releaseDraftSession,
  finishSession,
};
