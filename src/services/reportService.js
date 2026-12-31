const ExcelJS = require('exceljs');
const { AppError } = require('../errors');

function sanitizeFileSegment(value) {
  return String(value ?? '')
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'Lokasi';
}

function extractDatePart(timestampStr) {
  const s = String(timestampStr ?? '').trim();
  const match = s.match(/^\d{4}-\d{2}-\d{2}/);
  if (match) return match[0];
  const now = new Date();
  return now.toISOString().slice(0, 10);
}

function getValidationSummary(tidakSesuai, tidakAda, validatedCount) {
  const total = tidakSesuai + tidakAda;
  const validated = Math.min(validatedCount, total);
  return {
    validated,
    pending: total - validated,
    percentage: total === 0 ? 100 : Math.round((validated / total) * 100),
  };
}

/**
 * List the latest completed SO session per location, with optional search and date range filters.
 */
async function listReports(db, { search = '', dateFrom = '', dateTo = '' } = {}) {
  const q = String(search ?? '').trim();
  const from = String(dateFrom ?? '').trim();
  const to = String(dateTo ?? '').trim();

  const rows = await db.all(
    `WITH latest_sessions AS (
       SELECT s.*,
              ROW_NUMBER() OVER (
                PARTITION BY s.location_id
                ORDER BY s.finished_at DESC, s.id DESC
              ) AS rn,
              COUNT(*) OVER (PARTITION BY s.location_id) AS session_count
       FROM so_sessions s
       WHERE s.status = 'selesai'
     )
     SELECT
       ls.id AS session_id,
       ls.location_id,
       l.code AS location_code,
       COALESCE(u.username, NULLIF(ls.officer_username, ''), 'Petugas') AS officer_username,
       ls.started_at,
       ls.finished_at,
       ls.validated_at,
       ls.validated_by,
       ls.session_count,
       SUM(CASE WHEN r.status = 'sesuai' THEN 1 ELSE 0 END) AS sesuai_count,
       SUM(CASE WHEN r.status = 'tidak_sesuai' THEN 1 ELSE 0 END) AS tidak_sesuai_count,
       SUM(CASE WHEN r.status = 'tidak_ada' THEN 1 ELSE 0 END) AS tidak_ada_count,
       SUM(CASE
         WHEN r.status IN ('tidak_sesuai', 'tidak_ada')
           AND LENGTH(TRIM(COALESCE(r.note, ''))) > 0
         THEN 1 ELSE 0
       END) AS validated_count
     FROM latest_sessions ls
     JOIN locations l ON l.id = ls.location_id
     LEFT JOIN users u ON u.id = ls.user_id
     LEFT JOIN so_results r ON r.session_id = ls.id
     WHERE ls.rn = 1
       AND (
         ? = ''
         OR LOWER(l.code) LIKE LOWER(?)
         OR LOWER(COALESCE(u.username, ls.officer_username)) LIKE LOWER(?)
         OR EXISTS (
           SELECT 1
           FROM so_results sr
           WHERE sr.session_id = ls.id AND LOWER(sr.sku) LIKE LOWER(?)
         )
         OR EXISTS (
           SELECT 1
           FROM so_session_master_skus sms
           WHERE sms.session_id = ls.id AND LOWER(sms.sku) LIKE LOWER(?)
         )
       )
       AND (? = '' OR SUBSTR(ls.finished_at, 1, 10) >= ?)
       AND (? = '' OR SUBSTR(ls.finished_at, 1, 10) <= ?)
     GROUP BY ls.id, ls.location_id, l.code, u.username, ls.officer_username,
              ls.started_at, ls.finished_at, ls.validated_at, ls.validated_by, ls.session_count
     ORDER BY ls.finished_at DESC, l.code ASC`,
    q,
    `%${q}%`,
    `%${q}%`,
    `%${q}%`,
    `%${q}%`,
    from,
    from,
    to,
    to
  );

  return rows.map((r) => {
    const sesuai = Number(r.sesuai_count || 0);
    const tidakSesuai = Number(r.tidak_sesuai_count || 0);
    const tidakAda = Number(r.tidak_ada_count || 0);
    const validation = getValidationSummary(
      tidakSesuai,
      tidakAda,
      Number(r.validated_count || 0)
    );
    return {
      sessionId: r.session_id,
      locationId: r.location_id,
      locationCode: r.location_code,
      officer: r.officer_username,
      startedAt: r.started_at,
      finishedAt: r.finished_at,
      validatedAt: r.validated_at,
      validatedBy: r.validated_by,
      isValidated: Boolean(r.validated_at),
      sessionCount: Number(r.session_count),
      summary: {
        sesuai,
        tidakSesuai,
        tidakAda,
        totalScanned: sesuai + tidakSesuai,
        totalMaster: sesuai + tidakAda,
        validation,
      },
    };
  });
}

/**
 * Get full report details for a completed SO session.
 */
async function getReportDetail(db, sessionId) {
  const session = await db.get(
    `SELECT s.id, s.location_id, l.code AS location_code,
            COALESCE(u.username, NULLIF(s.officer_username, ''), 'Petugas') AS officer_username,
            s.status, s.started_at, s.finished_at, s.validated_at, s.validated_by
     FROM so_sessions s
     JOIN locations l ON l.id = s.location_id
     LEFT JOIN users u ON u.id = s.user_id
     WHERE s.id = ? AND s.status = 'selesai'`,
    sessionId
  );

  if (!session) {
    throw new AppError(404, 'Laporan SO tidak ditemukan');
  }

  const results = await db.all(
    `SELECT id, sku, status, expected_location, note
     FROM so_results
     WHERE session_id = ?
     ORDER BY id ASC`,
    sessionId
  );
  const masterSkuRows = await db.all(
    `SELECT sku
     FROM so_session_master_skus
     WHERE session_id = ?
     ORDER BY id ASC`,
    sessionId
  );
  const masterSkus = masterSkuRows.map((row) => row.sku);
  const reportMasterSkus =
    masterSkus.length > 0
      ? masterSkus
      : results
          .filter((row) => row.status === 'sesuai' || row.status === 'tidak_ada')
          .map((row) => row.sku);

  const sesuai = [];
  const tidakSesuai = [];
  const tidakAda = [];

  for (const row of results) {
    if (row.status === 'sesuai') {
      sesuai.push({
        id: row.id,
        sku: row.sku,
        keterangan: 'Sesuai lokasi',
        note: row.note,
      });
    } else if (row.status === 'tidak_sesuai') {
      tidakSesuai.push({
        id: row.id,
        sku: row.sku,
        expectedLocation: row.expected_location || null,
        keterangan: row.expected_location
          ? 'Terdaftar di lokasi lain'
          : 'Belum terdaftar di master',
        note: row.note,
      });
    } else if (row.status === 'tidak_ada') {
      tidakAda.push({
        id: row.id,
        sku: row.sku,
        keterangan: 'Tidak ditemukan saat scan di lokasi',
        note: row.note,
      });
    }
  }

  return {
    sessionId: session.id,
    locationId: session.location_id,
    locationCode: session.location_code,
    officer: session.officer_username,
    startedAt: session.started_at,
    finishedAt: session.finished_at,
    validatedAt: session.validated_at,
    validatedBy: session.validated_by,
    isValidated: Boolean(session.validated_at),
    masterSkus: reportMasterSkus,
    summary: {
      sesuai: sesuai.length,
      tidakSesuai: tidakSesuai.length,
      tidakAda: tidakAda.length,
      totalScanned: sesuai.length + tidakSesuai.length,
      totalMaster: sesuai.length + tidakAda.length,
      validation: getValidationSummary(
        tidakSesuai.length,
        tidakAda.length,
        [...tidakSesuai, ...tidakAda].filter((item) => item.note.trim()).length
      ),
    },
    items: {
      sesuai,
      tidakSesuai,
      tidakAda,
    },
  };
}

async function markReportDone(db, sessionId, username) {
  const result = await db.run(
    `UPDATE so_sessions
     SET validated_at = datetime('now', 'localtime'), validated_by = ?
     WHERE id = ? AND status = 'selesai' AND validated_at IS NULL`,
    username,
    sessionId
  );

  if (result.changes === 0) {
    const session = await db.get(
      'SELECT status, validated_at FROM so_sessions WHERE id = ?',
      sessionId
    );
    if (!session || session.status !== 'selesai') {
      throw new AppError(404, 'Laporan SO tidak ditemukan');
    }
    throw new AppError(409, 'Laporan ini sudah ditandai Done Revisi');
  }

  return getReportDetail(db, sessionId);
}

async function updateReportItemNote(db, sessionId, resultId, rawNote) {
  if (typeof rawNote !== 'string') {
    throw new AppError(400, 'Note wajib berupa teks');
  }
  const note = rawNote.trim();
  if (!note) {
    throw new AppError(400, 'Note wajib diisi');
  }
  if (note.length > 500) {
    throw new AppError(400, 'Note maksimal 500 karakter');
  }

  const result = await db.run(
    `UPDATE so_results
     SET note = ?
     WHERE id = ? AND session_id = ? AND status IN ('tidak_sesuai', 'tidak_ada')
       AND note = ''`,
    note,
    resultId,
    sessionId
  );

  if (result.changes === 0) {
    const existing = await db.get(
      `SELECT note FROM so_results
       WHERE id = ? AND session_id = ? AND status IN ('tidak_sesuai', 'tidak_ada')`,
      resultId,
      sessionId
    );
    if (existing && existing.note) {
      throw new AppError(409, 'Note untuk SKU ini sudah disimpan dan tidak dapat diubah');
    }
    throw new AppError(404, 'SKU Tidak Sesuai/Tidak Ada pada laporan ini tidak ditemukan');
  }
  return { id: resultId, note };
}

function styleHeaderRow(sheet) {
  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF0F172A' },
  };
  headerRow.alignment = { vertical: 'middle', horizontal: 'left' };
  headerRow.height = 24;
}

/**
 * Generate a 3-sheet Excel workbook (.xlsx) for a single SO report.
 */
async function buildSingleReportExcel(report) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Aplikasi SO Lokasi';
  workbook.created = new Date();

  const s1 = workbook.addWorksheet('Sesuai');
  s1.columns = [
    { header: 'No', key: 'no', width: 8 },
    { header: 'SKU', key: 'sku', width: 28 },
    { header: 'Lokasi', key: 'lokasi', width: 18 },
    { header: 'Keterangan', key: 'keterangan', width: 28 },
  ];
  styleHeaderRow(s1);
  report.items.sesuai.forEach((item, i) => {
    s1.addRow({
      no: i + 1,
      sku: item.sku,
      lokasi: report.locationCode,
      keterangan: item.keterangan,
    });
  });

  const s2 = workbook.addWorksheet('Tidak Sesuai Lokasi');
  s2.columns = [
    { header: 'No', key: 'no', width: 8 },
    { header: 'SKU', key: 'sku', width: 28 },
    { header: 'Lokasi Seharusnya', key: 'expectedLocation', width: 24 },
    { header: 'Keterangan', key: 'keterangan', width: 32 },
    { header: 'Note', key: 'note', width: 36 },
  ];
  styleHeaderRow(s2);
  report.items.tidakSesuai.forEach((item, i) => {
    s2.addRow({
      no: i + 1,
      sku: item.sku,
      expectedLocation: item.expectedLocation || '-',
      keterangan: item.keterangan,
      note: item.note,
    });
  });

  const s3 = workbook.addWorksheet('Tidak Ada di Lokasi');
  s3.columns = [
    { header: 'No', key: 'no', width: 8 },
    { header: 'SKU', key: 'sku', width: 28 },
    { header: 'Lokasi Master', key: 'lokasi', width: 18 },
    { header: 'Keterangan', key: 'keterangan', width: 36 },
    { header: 'Note', key: 'note', width: 36 },
  ];
  styleHeaderRow(s3);
  report.items.tidakAda.forEach((item, i) => {
    s3.addRow({
      no: i + 1,
      sku: item.sku,
      lokasi: report.locationCode,
      keterangan: item.keterangan,
      note: item.note,
    });
  });

  const buffer = await workbook.xlsx.writeBuffer();
  const datePart = extractDatePart(report.finishedAt);
  const filename = `Laporan_SO_${sanitizeFileSegment(report.locationCode)}_${datePart}.xlsx`;

  return { buffer: Buffer.from(buffer), filename };
}

/**
 * Generate a multi-location Excel workbook (.xlsx) for all filtered reports.
 */
async function buildAllReportsExcel(reports) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Aplikasi SO Lokasi';
  workbook.created = new Date();

  const summarySheet = workbook.addWorksheet('Ringkasan');
  summarySheet.columns = [
    { header: 'No', key: 'no', width: 8 },
    { header: 'Lokasi', key: 'lokasi', width: 18 },
    { header: 'Tanggal SO', key: 'tanggal', width: 22 },
    { header: 'Petugas', key: 'petugas', width: 20 },
    { header: 'Sesuai', key: 'sesuai', width: 12 },
    { header: 'Tidak Sesuai Lokasi', key: 'tidakSesuai', width: 20 },
    { header: 'Tidak Ada di Lokasi', key: 'tidakAda', width: 20 },
    { header: 'Total Scan', key: 'totalScanned', width: 14 },
  ];
  styleHeaderRow(summarySheet);

  const sSesuai = workbook.addWorksheet('Sesuai');
  sSesuai.columns = [
    { header: 'Lokasi SO', key: 'lokasi', width: 18 },
    { header: 'Tanggal SO', key: 'tanggal', width: 22 },
    { header: 'Petugas', key: 'petugas', width: 18 },
    { header: 'SKU', key: 'sku', width: 28 },
  ];
  styleHeaderRow(sSesuai);

  const sTidakSesuai = workbook.addWorksheet('Tidak Sesuai Lokasi');
  sTidakSesuai.columns = [
    { header: 'Lokasi SO', key: 'lokasi', width: 18 },
    { header: 'Tanggal SO', key: 'tanggal', width: 22 },
    { header: 'Petugas', key: 'petugas', width: 18 },
    { header: 'SKU', key: 'sku', width: 28 },
    { header: 'Lokasi Seharusnya', key: 'expectedLocation', width: 24 },
    { header: 'Keterangan', key: 'keterangan', width: 32 },
    { header: 'Note', key: 'note', width: 36 },
  ];
  styleHeaderRow(sTidakSesuai);

  const sTidakAda = workbook.addWorksheet('Tidak Ada di Lokasi');
  sTidakAda.columns = [
    { header: 'Lokasi SO', key: 'lokasi', width: 18 },
    { header: 'Tanggal SO', key: 'tanggal', width: 22 },
    { header: 'Petugas', key: 'petugas', width: 18 },
    { header: 'SKU', key: 'sku', width: 28 },
    { header: 'Keterangan', key: 'keterangan', width: 34 },
    { header: 'Note', key: 'note', width: 36 },
  ];
  styleHeaderRow(sTidakAda);

  reports.forEach((rep, idx) => {
    summarySheet.addRow({
      no: idx + 1,
      lokasi: rep.locationCode,
      tanggal: rep.finishedAt,
      petugas: rep.officer,
      sesuai: rep.summary.sesuai,
      tidakSesuai: rep.summary.tidakSesuai,
      tidakAda: rep.summary.tidakAda,
      totalScanned: rep.summary.totalScanned,
    });

    rep.items.sesuai.forEach((item) => {
      sSesuai.addRow({
        lokasi: rep.locationCode,
        tanggal: rep.finishedAt,
        petugas: rep.officer,
        sku: item.sku,
      });
    });

    rep.items.tidakSesuai.forEach((item) => {
      sTidakSesuai.addRow({
        lokasi: rep.locationCode,
        tanggal: rep.finishedAt,
        petugas: rep.officer,
        sku: item.sku,
        expectedLocation: item.expectedLocation || '-',
        keterangan: item.keterangan,
        note: item.note,
      });
    });

    rep.items.tidakAda.forEach((item) => {
      sTidakAda.addRow({
        lokasi: rep.locationCode,
        tanggal: rep.finishedAt,
        petugas: rep.officer,
        sku: item.sku,
        keterangan: item.keterangan,
        note: item.note,
      });
    });
  });

  const buffer = await workbook.xlsx.writeBuffer();
  const datePart = new Date().toISOString().slice(0, 10);
  const filename = `Laporan_SO_Semua_Lokasi_${datePart}.xlsx`;

  return { buffer: Buffer.from(buffer), filename };
}

function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Generate UTF-8 CSV with Status column for a single SO report.
 */
function buildSingleReportCsv(report) {
  const lines = [['Status', 'SKU', 'Lokasi Seharusnya', 'Keterangan', 'Note'].map(escapeCsvCell).join(',')];

  for (const item of report.items.sesuai) {
    lines.push(
      ['Sesuai', item.sku, report.locationCode, item.keterangan, item.note]
        .map(escapeCsvCell)
        .join(',')
    );
  }
  for (const item of report.items.tidakSesuai) {
    lines.push(
      ['Tidak Sesuai Lokasi', item.sku, item.expectedLocation || '-', item.keterangan, item.note]
        .map(escapeCsvCell)
        .join(',')
    );
  }
  for (const item of report.items.tidakAda) {
    lines.push(
      ['Tidak Ada di Lokasi', item.sku, report.locationCode, item.keterangan, item.note]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  const datePart = extractDatePart(report.finishedAt);
  const filename = `Laporan_SO_${sanitizeFileSegment(report.locationCode)}_${datePart}.csv`;
  const csvContent = `\uFEFF${lines.join('\r\n')}\r\n`;

  return { buffer: Buffer.from(csvContent, 'utf8'), filename };
}

module.exports = {
  listReports,
  getReportDetail,
  markReportDone,
  updateReportItemNote,
  buildSingleReportExcel,
  buildAllReportsExcel,
  buildSingleReportCsv,
  sanitizeFileSegment,
};
