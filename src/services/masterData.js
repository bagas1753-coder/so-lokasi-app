const { AppError } = require('../errors');
const { runInTransaction } = require('../db');

/**
 * Parse multiline / tab / comma separated SKU text:
 * - splits by newline, tab, comma
 * - trims whitespace
 * - removes empty values
 * - deduplicates preserving first-seen order
 */
function parseSkuInput(rawInput) {
  const text = Array.isArray(rawInput) ? rawInput.join('\n') : String(rawInput ?? '');
  const tokens = text.split(/[\r\n\t,]+/);

  const seen = new Set();
  const skus = [];
  let totalNonEmpty = 0;
  let duplicateInInput = 0;

  for (const token of tokens) {
    const cleaned = token.trim();
    if (!cleaned) continue;
    totalNonEmpty += 1;
    if (seen.has(cleaned)) {
      duplicateInInput += 1;
      continue;
    }
    seen.add(cleaned);
    skus.push(cleaned);
  }

  return {
    skus,
    totalNonEmpty,
    duplicateInInput,
  };
}

/**
 * Save master SKUs for a rack location. Appends new SKUs and skips duplicates.
 */
function saveLocationSkus(db, { locationCode, rawSkus, userId }) {
  const code = String(locationCode ?? '').trim();
  if (!code) {
    throw new AppError(400, 'Lokasi rak wajib diisi');
  }

  const parsed = parseSkuInput(rawSkus);
  if (parsed.skus.length === 0) {
    throw new AppError(400, 'Minimal 1 SKU harus diisi');
  }

  return runInTransaction(db, () => {
    let loc = db
      .prepare('SELECT id, code FROM locations WHERE code = ? COLLATE NOCASE')
      .get(code);

    if (!loc) {
      const insertLoc = db
        .prepare('INSERT INTO locations (code) VALUES (?)')
        .run(code);
      loc = { id: Number(insertLoc.lastInsertRowid), code };
    }

    db.prepare(
      'UPDATE locations SET master_revision = master_revision + 1 WHERE id = ?'
    ).run(loc.id);
    db.prepare(
      "DELETE FROM so_sessions WHERE location_id = ? AND status = 'draft'"
    ).run(loc.id);

    db.prepare(
      'DELETE FROM location_skus WHERE location_id = ?'
    ).run(loc.id);

    const insertSkuStmt = db.prepare(
      'INSERT OR IGNORE INTO location_skus (location_id, sku, created_by) VALUES (?, ?, ?)'
    );

    let addedCount = 0;
    let existingCount = 0;

    for (const sku of parsed.skus) {
      const res = insertSkuStmt.run(loc.id, sku, userId);
      if (res.changes > 0) {
        addedCount += 1;
      } else {
        existingCount += 1;
      }
    }

    return {
      locationId: loc.id,
      locationCode: loc.code,
      addedCount,
      existingCount,
      uniqueInputCount: parsed.skus.length,
      duplicateInInput: parsed.duplicateInInput,
      summary: `${addedCount} ditambahkan, ${existingCount} sudah ada`,
    };
  });
}

/**
 * List all rack locations with registered master SKU counts.
 */
function listMasterLocations(db, search = '') {
  const q = String(search ?? '').trim();
  const rows = db
    .prepare(
      `SELECT l.id, l.code, l.created_at, COUNT(ls.id) AS sku_count
       FROM locations l
       LEFT JOIN location_skus ls ON ls.location_id = l.id
       WHERE (? = '' OR l.code LIKE ?)
       GROUP BY l.id
       ORDER BY l.code ASC`
    )
    .all(q, `%${q}%`);

  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    createdAt: r.created_at,
    skuCount: Number(r.sku_count),
  }));
}

/**
 * Get master SKUs registered at a specific location.
 */
function getLocationDetail(db, locationId, search = '') {
  const loc = db
    .prepare('SELECT id, code, created_at FROM locations WHERE id = ?')
    .get(locationId);

  if (!loc) {
    throw new AppError(404, 'Lokasi tidak ditemukan');
  }

  const q = String(search ?? '').trim();
  const skus = db
    .prepare(
      `SELECT ls.id, ls.sku, ls.created_at, u.username AS created_by
       FROM location_skus ls
       LEFT JOIN users u ON u.id = ls.created_by
       WHERE ls.location_id = ? AND (? = '' OR ls.sku LIKE ?)
       ORDER BY ls.id ASC`
    )
    .all(locationId, q, `%${q}%`);

  return {
    location: {
      id: loc.id,
      code: loc.code,
      createdAt: loc.created_at,
    },
    skus: skus.map((s) => ({
      id: s.id,
      sku: s.sku,
      createdAt: s.created_at,
      createdBy: s.created_by || '-',
    })),
  };
}

/**
 * Delete a single master SKU from a location.
 */
function deleteLocationSku(db, locationId, skuId) {
  const res = runInTransaction(db, () => {
    const deleted = db
      .prepare('DELETE FROM location_skus WHERE id = ? AND location_id = ?')
      .run(skuId, locationId);
    if (deleted.changes > 0) {
      db.prepare(
        'UPDATE locations SET master_revision = master_revision + 1 WHERE id = ?'
      ).run(locationId);
      db.prepare(
        "DELETE FROM so_sessions WHERE location_id = ? AND status = 'draft'"
      ).run(locationId);
    }
    return deleted;
  });

  if (res.changes === 0) {
    throw new AppError(404, 'Data SKU pada lokasi tersebut tidak ditemukan');
  }
  return { deleted: true };
}

/**
 * Rename a master SKU at a location.
 * Completed SO reports remain unchanged because they use materialized so_results.
 */
function updateLocationSku(db, locationId, skuId, rawSku) {
  const sku = String(rawSku ?? '').trim();
  if (!sku) {
    throw new AppError(400, 'SKU baru wajib diisi');
  }

  const current = db
    .prepare('SELECT id, sku FROM location_skus WHERE id = ? AND location_id = ?')
    .get(skuId, locationId);
  if (!current) {
    throw new AppError(404, 'Data SKU pada lokasi tersebut tidak ditemukan');
  }

  try {
    runInTransaction(db, () => {
      db.prepare(
        'UPDATE location_skus SET sku = ? WHERE id = ? AND location_id = ?'
      ).run(sku, skuId, locationId);
      db.prepare(
        'UPDATE locations SET master_revision = master_revision + 1 WHERE id = ?'
      ).run(locationId);
      db.prepare(
        "DELETE FROM so_sessions WHERE location_id = ? AND status = 'draft'"
      ).run(locationId);
    });
  } catch (err) {
    if (String(err.message || '').includes('UNIQUE constraint failed')) {
      throw new AppError(409, `SKU "${sku}" sudah terdaftar di lokasi ini`);
    }
    throw err;
  }

  return { updated: true, oldSku: current.sku, sku };
}

/**
 * Delete a location (only if no SO sessions reference it) or clear its master SKUs.
 */
function deleteLocation(db, locationId) {
  const loc = db.prepare('SELECT id, code FROM locations WHERE id = ?').get(locationId);
  if (!loc) {
    throw new AppError(404, 'Lokasi tidak ditemukan');
  }

  const sessionCount = db
    .prepare('SELECT COUNT(*) AS cnt FROM so_sessions WHERE location_id = ?')
    .get(locationId).cnt;

  if (Number(sessionCount) > 0) {
    throw new AppError(
      409,
      `Lokasi ${loc.code} sudah memiliki riwayat SO sehingga tidak dapat dihapus permanen. Anda dapat menghapus SKU-nya satu per satu.`
    );
  }

  db.prepare('DELETE FROM locations WHERE id = ?').run(locationId);
  return { deleted: true, code: loc.code };
}

module.exports = {
  parseSkuInput,
  saveLocationSkus,
  listMasterLocations,
  getLocationDetail,
  deleteLocationSku,
  updateLocationSku,
  deleteLocation,
};
