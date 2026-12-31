const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const http = require('node:http');
const ExcelJS = require('exceljs');
const { DatabaseSync } = require('node:sqlite');

const { createApp } = require('../src/app');
const { createDatabaseBackup } = require('../src/db');

class HttpClient {
  constructor(app) {
    this.app = app;
    this.cookie = '';
  }

  async request(urlPath, { method = 'GET', body, headers = {} } = {}) {
    const reqHeaders = {};
    for (const [k, v] of Object.entries(headers)) {
      reqHeaders[k.toLowerCase()] = v;
    }
    reqHeaders['host'] = 'localhost';
    if (this.cookie) {
      reqHeaders.cookie = this.cookie;
    }

    let payloadBuf = null;
    if (body !== undefined) {
      payloadBuf = Buffer.from(JSON.stringify(body), 'utf8');
      reqHeaders['content-type'] = 'application/json';
      reqHeaders['content-length'] = String(payloadBuf.length);
    }

    const socket = new PassThrough();
    socket.remoteAddress = '127.0.0.1';
    socket.encrypted = false;

    const req = new http.IncomingMessage(socket);
    req.socket = socket;
    req.connection = socket;
    req.method = method;
    req.url = urlPath;
    req.headers = reqHeaders;

    const res = new http.ServerResponse(req);
    res.assignSocket(socket);

    const bodyChunks = [];
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    res.write = (chunk, encoding, cb) => {
      if (chunk) {
        bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      }
      return origWrite(chunk, encoding, cb);
    };
    res.end = (chunk, encoding, cb) => {
      if (chunk) {
        bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      }
      return origEnd(chunk, encoding, cb);
    };

    const completionPromise = new Promise((resolve, reject) => {
      res.on('finish', resolve);
      res.on('error', reject);
    });

    this.app(req, res);

    if (payloadBuf) {
      req.push(payloadBuf);
    }
    req.push(null);

    await completionPromise;

    const rawSetCookie = res.getHeader('set-cookie');
    const setCookies = Array.isArray(rawSetCookie)
      ? rawSetCookie
      : rawSetCookie
      ? [rawSetCookie]
      : [];
    for (const c of setCookies) {
      const pair = String(c).split(';')[0];
      if (pair.startsWith('so_session=')) {
        const val = pair.slice('so_session='.length);
        this.cookie = val ? pair : '';
      }
    }

    const rawHeaders = new Headers();
    for (const [k, v] of Object.entries(res.getHeaders())) {
      if (Array.isArray(v)) {
        v.forEach((item) => rawHeaders.append(k, String(item)));
      } else if (v !== undefined) {
        rawHeaders.set(k, String(v));
      }
    }

    const buffer = Buffer.concat(bodyChunks);
    const contentType = String(res.getHeader('content-type') || '');
    let data = null;
    if (contentType.includes('application/json')) {
      try {
        data = JSON.parse(buffer.toString('utf8'));
      } catch {
        data = null;
      }
    }

    return {
      status: res.statusCode,
      headers: rawHeaders,
      data,
      buffer,
    };
  }
}

async function createTestHarness() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'so-lokasi-test-'));
  const { app, db, config } = createApp({
    dataDir: tmpDir,
    dbPath: path.join(tmpDir, 'test.sqlite'),
    backupDir: path.join(tmpDir, 'backups'),
    loginMaxAttempts: 5,
    loginLockDurationMs: 60_000,
  });

  return {
    app,
    db,
    config,
    tmpDir,
    newClient: () => new HttpClient(app),
    close: async () => {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('PRD End-to-End Flow: Auth, RBAC, Input Data 500+ SKU, SO Lock, Comparison, Reports, Export & Backup', async (t) => {
  const env = await createTestHarness();
  t.after(() => env.close());

  const masterClient = env.newClient();
  const adminClient = env.newClient();
  const staffClient = env.newClient();

  await t.test('1. Seed Master login works and password is stored as Argon2id hash', async () => {
    // Check DB does not contain plaintext password
    const row = env.db
      .prepare('SELECT username, password_hash, role FROM users WHERE username = ?')
      .get('Bagas.kdy');
    assert.equal(row.role, 'master');
    assert.ok(row.password_hash.startsWith('$argon2id$'));
    assert.ok(!row.password_hash.includes('211096'));

    // Wrong password returns generic message
    const badPass = await masterClient.request('/api/auth/login', {
      method: 'POST',
      body: { username: 'Bagas.kdy', password: 'wrongpassword' },
    });
    assert.equal(badPass.status, 401);
    assert.equal(badPass.data.error, 'User atau password salah');
    assert.equal(masterClient.cookie, '');

    // Wrong username returns same generic message
    const badUser = await masterClient.request('/api/auth/login', {
      method: 'POST',
      body: { username: 'nobody_here', password: 'wrongpassword' },
    });
    assert.equal(badUser.status, 401);
    assert.equal(badUser.data.error, 'User atau password salah');

    // Valid Master login (6-char seed password exempted)
    const okLogin = await masterClient.request('/api/auth/login', {
      method: 'POST',
      body: { username: 'Bagas.kdy', password: '211096' },
    });
    assert.equal(okLogin.status, 200);
    assert.equal(okLogin.data.user.username, 'Bagas.kdy');
    assert.equal(okLogin.data.user.role, 'master');
    assert.ok(masterClient.cookie.startsWith('so_session='));
  });

  await t.test('2. Rate limiting blocks after 5 failed login attempts', async () => {
    const bruteClient = env.newClient();
    for (let i = 0; i < 4; i++) {
      const r = await bruteClient.request('/api/auth/login', {
        method: 'POST',
        body: { username: 'locktest', password: 'badpassword1' },
      });
      assert.equal(r.status, 401);
    }
    const fifth = await bruteClient.request('/api/auth/login', {
      method: 'POST',
      body: { username: 'locktest', password: 'badpassword1' },
    });
    assert.equal(fifth.status, 429);

    const sixth = await bruteClient.request('/api/auth/login', {
      method: 'POST',
      body: { username: 'locktest', password: 'badpassword1' },
    });
    assert.equal(sixth.status, 429);
  });

  await t.test('3. Data User CRUD, validation, Master protection, and RBAC', async () => {
    // Password < 8 chars rejected
    const shortPass = await masterClient.request('/api/users', {
      method: 'POST',
      body: { username: 'shorty', password: '1234567', role: 'staff' },
    });
    assert.equal(shortPass.status, 400);

    // Create Admin and Staff
    const createAdmin = await masterClient.request('/api/users', {
      method: 'POST',
      body: { username: 'admin1', password: 'PasswordAdmin1', role: 'admin' },
    });
    assert.equal(createAdmin.status, 201);

    const createStaff = await masterClient.request('/api/users', {
      method: 'POST',
      body: { username: 'staff1', password: 'PasswordStaff1', role: 'staff' },
    });
    assert.equal(createStaff.status, 201);

    const createTemp = await masterClient.request('/api/users', {
      method: 'POST',
      body: { username: 'staff_temp', password: 'PasswordTemp1', role: 'staff' },
    });
    assert.equal(createTemp.status, 201);

    // Duplicate username rejected (case-insensitive)
    const dupUser = await masterClient.request('/api/users', {
      method: 'POST',
      body: { username: 'ADMIN1', password: 'PasswordAdmin1', role: 'admin' },
    });
    assert.equal(dupUser.status, 409);

    // Admin logs in
    const adminLogin = await adminClient.request('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin1', password: 'PasswordAdmin1' },
    });
    assert.equal(adminLogin.status, 200);

    // Admin cannot delete or edit Master
    const listRes = await adminClient.request('/api/users');
    const masterRow = listRes.data.users.find((u) => u.role === 'master');
    const delMaster = await adminClient.request(`/api/users/${masterRow.id}`, {
      method: 'DELETE',
    });
    assert.equal(delMaster.status, 403);

    const editMaster = await adminClient.request(`/api/users/${masterRow.id}`, {
      method: 'PUT',
      body: { role: 'staff' },
    });
    assert.equal(editMaster.status, 403);

    // Even Master cannot delete Master or downgrade Master role
    const selfDelMaster = await masterClient.request(`/api/users/${masterRow.id}`, {
      method: 'DELETE',
    });
    assert.equal(selfDelMaster.status, 403);

    const selfDowngrade = await masterClient.request(`/api/users/${masterRow.id}`, {
      method: 'PUT',
      body: { role: 'admin' },
    });
    assert.equal(selfDowngrade.status, 403);

    // Admin edits & deletes temp user
    const editTemp = await adminClient.request(`/api/users/${createTemp.data.user.id}`, {
      method: 'PUT',
      body: { role: 'admin', password: 'NewPassword123' },
    });
    assert.equal(editTemp.status, 200);
    assert.equal(editTemp.data.user.role, 'admin');

    const delTemp = await adminClient.request(`/api/users/${createTemp.data.user.id}`, {
      method: 'DELETE',
    });
    assert.equal(delTemp.status, 200);

    // Staff logs in & is blocked from Data User and Input Data with 403
    const staffLogin = await staffClient.request('/api/auth/login', {
      method: 'POST',
      body: { username: 'staff1', password: 'PasswordStaff1' },
    });
    assert.equal(staffLogin.status, 200);

    const staffUsers = await staffClient.request('/api/users');
    assert.equal(staffUsers.status, 403);

    const staffCreateUser = await staffClient.request('/api/users', {
      method: 'POST',
      body: { username: 'hack', password: 'Password123', role: 'admin' },
    });
    assert.equal(staffCreateUser.status, 403);

    const staffMasterGet = await staffClient.request('/api/master/locations');
    assert.equal(staffMasterGet.status, 403);

    const staffMasterPost = await staffClient.request('/api/master/locations', {
      method: 'POST',
      body: { locationCode: 'X-01', skus: 'SKU-1' },
    });
    assert.equal(staffMasterPost.status, 403);
  });

  await t.test('4. Input Data supports 500+ Excel paste rows, replacement for existing locations, and multi-location SKUs', async () => {
    const bulkLines = [];
    for (let i = 1; i <= 500; i++) {
      bulkLines.push(`  BULK-${String(i).padStart(4, '0')}  `);
    }
    // Include blank lines and duplicates
    bulkLines.push('', '   ', 'BULK-0001', 'BULK-0002');

    const bulkRes = await adminClient.request('/api/master/locations', {
      method: 'POST',
      body: { locationCode: 'A-01-03', skus: bulkLines.join('\n') },
    });
    assert.equal(bulkRes.status, 201);
    assert.equal(bulkRes.data.addedCount, 500);
    assert.equal(bulkRes.data.existingCount, 0);
    assert.equal(bulkRes.data.duplicateInInput, 2);

    const barcodeMasterRes = await masterClient.request('/api/master/locations', {
      method: 'POST',
      body: {
        locationCode: 'BARCODE-01',
        skus: 'LESTARI240B~5756DG~7RTH05BK~6~167\n7rh rao bk\n7RhRaObK',
      },
    });
    assert.equal(barcodeMasterRes.status, 201);
    assert.equal(barcodeMasterRes.data.addedCount, 2);
    assert.equal(barcodeMasterRes.data.duplicateInInput, 1);
    const barcodeMaster = await adminClient.request(
      `/api/master/locations/${barcodeMasterRes.data.locationId}`
    );
    assert.deepEqual(barcodeMaster.data.skus.map((item) => item.sku), ['7RTH05BK', '7RHRAOBK']);

    // Replacing data for the same rack uses the new input only
    const replaceRes = await masterClient.request('/api/master/locations', {
      method: 'POST',
      body: {
        locationCode: 'a-01-03',
        skus: 'BULK-0001\tBULK-0002, SKU-EXTRA-1, SKU-EXTRA-2',
      },
    });
    assert.equal(replaceRes.status, 201);
    assert.equal(replaceRes.data.locationCode, 'A-01-03');
    assert.equal(replaceRes.data.addedCount, 4);
    assert.equal(replaceRes.data.existingCount, 0);

    // Inspect and delete one SKU
    const detail = await adminClient.request(`/api/master/locations/${bulkRes.data.locationId}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.data.skus.length, 4);
    const extra2 = detail.data.skus.find((s) => s.sku === 'SKU-EXTRA-2');
    const delSku = await adminClient.request(
      `/api/master/locations/${bulkRes.data.locationId}/skus/${extra2.id}`,
      { method: 'DELETE' }
    );
    assert.equal(delSku.status, 200);

    // Seed small racks for precise SO comparison test + multi-location SKU
    await adminClient.request('/api/master/locations', {
      method: 'POST',
      body: { locationCode: 'R-01', skus: 'SKU-A\nSKU-B\nSKU-MISSING\nSKU-SHARED' },
    });
    await adminClient.request('/api/master/locations', {
      method: 'POST',
      body: { locationCode: 'R-02', skus: 'SKU-OTHER\nSKU-SHARED' },
    });
  });

  let finishedReportSessionId;

  await t.test('5. SO Lokasi: Draft, Lock Concurrency, Duplicate Scan Rejection, Delete Scan, Comparison & SO Ulang', async () => {
    const listRes = await staffClient.request('/api/so/locations');
    assert.equal(listRes.status, 200);
    const r01 = listRes.data.locations.find((l) => l.code === 'R-01');
    assert.equal(r01.status, 'belum');

    // Staff opens R-01 -> draft created
    const startRes = await staffClient.request(`/api/so/locations/${r01.id}/start`, {
      method: 'POST',
    });
    assert.equal(startRes.status, 200);
    const sessionId = startRes.data.session.id;
    assert.equal(startRes.data.session.status, 'draft');

    // Admin tries to open R-01 concurrently -> blocked 409 lock
    const lockRes = await adminClient.request(`/api/so/locations/${r01.id}/start`, {
      method: 'POST',
    });
    assert.equal(lockRes.status, 409);

    // Staff scans SKUs
    const s1 = await staffClient.request(`/api/so/sessions/${sessionId}/scans`, {
      method: 'POST',
      body: { sku: ' s k u - a ' },
    });
    assert.equal(s1.status, 201);
    assert.equal(s1.data.totalScans, 1);
    assert.equal(s1.data.scan.sku, 'SKU-A');

    // Duplicate scan rejected
    const sDup = await staffClient.request(`/api/so/sessions/${sessionId}/scans`, {
      method: 'POST',
      body: { sku: 'SKU-A' },
    });
    assert.equal(sDup.status, 409);
    assert.equal(sDup.data.duplicate, true);

    // Resume draft by same staff returns saved scans
    const resumeRes = await staffClient.request(`/api/so/locations/${r01.id}/start`, {
      method: 'POST',
    });
    assert.equal(resumeRes.status, 200);
    assert.equal(resumeRes.data.session.id, sessionId);
    assert.equal(resumeRes.data.session.scans.length, 1);

    // Add remaining test scans + a temporary one to delete
    await staffClient.request(`/api/so/sessions/${sessionId}/scans`, {
      method: 'POST',
      body: { sku: 'SKU-SHARED' },
    });
    await staffClient.request(`/api/so/sessions/${sessionId}/scans`, {
      method: 'POST',
      body: { sku: 'SKU-OTHER' },
    });
    await staffClient.request(`/api/so/sessions/${sessionId}/scans`, {
      method: 'POST',
      body: { sku: 'SKU-UNKNOWN' },
    });
    const sTemp = await staffClient.request(`/api/so/sessions/${sessionId}/scans`, {
      method: 'POST',
      body: { sku: 'SKU-ACCIDENTAL' },
    });
    const delRes = await staffClient.request(
      `/api/so/sessions/${sessionId}/scans/${sTemp.data.scan.id}`,
      { method: 'DELETE' }
    );
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.totalScans, 4);

    // Finish SO
    const finishRes = await staffClient.request(`/api/so/sessions/${sessionId}/finish`, {
      method: 'POST',
    });
    assert.equal(finishRes.status, 200);
    assert.equal(finishRes.data.status, 'selesai');
    assert.deepEqual(finishRes.data.summary, {
      sesuai: 2, // SKU-A, SKU-SHARED
      tidakSesuai: 2, // SKU-OTHER (expected R-02), SKU-UNKNOWN (null)
      tidakAda: 2, // SKU-B, SKU-MISSING
      totalScanned: 4,
      totalMaster: 4,
    });
    finishedReportSessionId = sessionId;

    // Verify report detail
    const repDetail = await staffClient.request(`/api/reports/${sessionId}`);
    assert.equal(repDetail.status, 200);
    assert.deepEqual(repDetail.data.report.summary.validation, {
      validated: 0,
      pending: 4,
      percentage: 0,
    });
    assert.deepEqual(repDetail.data.report.masterSkus, [
      'SKU-A',
      'SKU-B',
      'SKU-MISSING',
      'SKU-SHARED',
    ]);
    const tidakSesuaiOther = repDetail.data.report.items.tidakSesuai.find(
      (x) => x.sku === 'SKU-OTHER'
    );
    assert.equal(tidakSesuaiOther.expectedLocation, 'R-02');
    assert.equal(tidakSesuaiOther.keterangan, 'Terdaftar di lokasi lain');

    const tidakSesuaiUnk = repDetail.data.report.items.tidakSesuai.find(
      (x) => x.sku === 'SKU-UNKNOWN'
    );
    assert.equal(tidakSesuaiUnk.expectedLocation, null);
    assert.equal(tidakSesuaiUnk.keterangan, 'Belum terdaftar di master');

    const noteOther = await staffClient.request(
      `/api/reports/${sessionId}/items/${tidakSesuaiOther.id}/note`,
      { method: 'PATCH', body: { note: 'Ditemukan di rak R-02' } }
    );
    assert.equal(noteOther.status, 200);
    const editSavedNote = await staffClient.request(
      `/api/reports/${sessionId}/items/${tidakSesuaiOther.id}/note`,
      { method: 'PATCH', body: { note: 'Ubah setelah simpan' } }
    );
    assert.equal(editSavedNote.status, 409);
    const missingSku = repDetail.data.report.items.tidakAda.find((x) => x.sku === 'SKU-MISSING');
    const noteMissing = await staffClient.request(
      `/api/reports/${sessionId}/items/${missingSku.id}/note`,
      { method: 'PATCH', body: { note: 'Perlu pengecekan stok' } }
    );
    assert.equal(noteMissing.status, 200);
    const reportAfterNotes = await staffClient.request(`/api/reports/${sessionId}`);
    assert.deepEqual(reportAfterNotes.data.report.summary.validation, {
      validated: 2,
      pending: 2,
      percentage: 50,
    });
    assert.equal(
      reportAfterNotes.data.report.items.tidakSesuai.find((x) => x.sku === 'SKU-OTHER').note,
      'Ditemukan di rak R-02'
    );
    assert.equal(
      reportAfterNotes.data.report.items.tidakAda.find((x) => x.sku === 'SKU-MISSING').note,
      'Perlu pengecekan stok'
    );
    const reportsWithValidation = await staffClient.request('/api/reports');
    const listedReport = reportsWithValidation.data.reports.find(
      (report) => report.sessionId === sessionId
    );
    assert.deepEqual(listedReport.summary.validation, {
      validated: 2,
      pending: 2,
      percentage: 50,
    });
    const reportsBySku = await staffClient.request('/api/reports?search=SKU-OTHER');
    assert.equal(reportsBySku.status, 200);
    assert.deepEqual(
      reportsBySku.data.reports.map((report) => report.sessionId),
      [sessionId]
    );

    const staffCannotMarkDone = await staffClient.request(
      `/api/reports/${sessionId}/done`,
      { method: 'PATCH' }
    );
    assert.equal(staffCannotMarkDone.status, 403);
    const markDone = await adminClient.request(`/api/reports/${sessionId}/done`, {
      method: 'PATCH',
    });
    assert.equal(markDone.status, 200);
    assert.equal(markDone.data.report.isValidated, true);
    assert.equal(markDone.data.report.validatedBy, 'admin1');
    assert.ok(markDone.data.report.validatedAt);
    const markDoneAgain = await masterClient.request(`/api/reports/${sessionId}/done`, {
      method: 'PATCH',
    });
    assert.equal(markDoneAgain.status, 409);

    // After completion the location disappears from SO Lokasi.
    const completedList = await staffClient.request('/api/so/locations');
    assert.equal(completedList.data.locations.find((l) => l.code === 'R-01'), undefined);

    // Input ulang master data reactivates the location for a new SO cycle.
    const reactivate = await masterClient.request('/api/master/locations', {
      method: 'POST',
      body: { locationCode: 'R-01', skus: 'SKU-A\nSKU-B\nSKU-MISSING\nSKU-SHARED' },
    });
    assert.equal(reactivate.status, 201);
    const reactivatedList = await staffClient.request('/api/so/locations');
    assert.equal(reactivate.status, 201);
    const reactivatedR01 = reactivatedList.data.locations.find((l) => l.code === 'R-01');
    assert.equal(reactivatedR01.status, 'belum');

    // SO Ulang on the reactivated cycle creates a new session and keeps report history.
    const reStart = await adminClient.request(`/api/so/locations/${r01.id}/start`, {
      method: 'POST',
    });
    assert.equal(reStart.status, 200);
    assert.notEqual(reStart.data.session.id, sessionId);
    for (const sku of ['SKU-A', 'SKU-B', 'SKU-MISSING', 'SKU-SHARED']) {
      await adminClient.request(`/api/so/sessions/${reStart.data.session.id}/scans`, {
        method: 'POST',
        body: { sku },
      });
    }
    const reFinish = await adminClient.request(
      `/api/so/sessions/${reStart.data.session.id}/finish`,
      { method: 'POST' }
    );
    assert.equal(reFinish.status, 200);
    assert.equal(reFinish.data.summary.sesuai, 4);
    assert.equal(reFinish.data.summary.tidakSesuai, 0);
    assert.equal(reFinish.data.summary.tidakAda, 0);

    const reportsList = await staffClient.request('/api/reports');
    const r01Rep = reportsList.data.reports.find((r) => r.locationCode === 'R-01');
    assert.equal(r01Rep.sessionId, reStart.data.session.id);
    assert.equal(r01Rep.sessionCount, 2);
    assert.equal(r01Rep.isValidated, false);

    const markLatestDone = await masterClient.request(
      `/api/reports/${reStart.data.session.id}/done`,
      { method: 'PATCH' }
    );
    assert.equal(markLatestDone.status, 200);
    assert.equal(markLatestDone.data.report.validatedBy, 'Bagas.kdy');
  });

  await t.test('6. Reports Export (.xlsx 3 sheets, .csv, all locations) and SQLite backup', async () => {
    // Export the first R-01 session (which has items in all 3 categories)
    const xlsxRes = await staffClient.request(
      `/api/reports/${finishedReportSessionId}/export?format=xlsx`
    );
    assert.equal(xlsxRes.status, 200);
    assert.match(
      xlsxRes.headers.get('content-disposition'),
      /^attachment; filename="Laporan_SO_R-01_\d{4}-\d{2}-\d{2}\.xlsx"$/
    );

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxRes.buffer);
    assert.deepEqual(
      wb.worksheets.map((ws) => ws.name),
      ['Sesuai', 'Tidak Sesuai Lokasi', 'Tidak Ada di Lokasi']
    );
    assert.equal(wb.getWorksheet('Sesuai').rowCount, 3); // header + 2 rows
    assert.equal(wb.getWorksheet('Tidak Sesuai Lokasi').rowCount, 3);
    assert.equal(wb.getWorksheet('Tidak Ada di Lokasi').rowCount, 3);

    // Export CSV
    const csvRes = await staffClient.request(
      `/api/reports/${finishedReportSessionId}/export?format=csv`
    );
    assert.equal(csvRes.status, 200);
    const csvText = csvRes.buffer.toString('utf8');
    assert.ok(csvText.includes('Tidak Sesuai Lokasi,SKU-OTHER,R-02,Terdaftar di lokasi lain'));

    // Export all locations
    const allRes = await staffClient.request('/api/reports/export/all');
    assert.equal(allRes.status, 200);
    const wbAll = new ExcelJS.Workbook();
    await wbAll.xlsx.load(allRes.buffer);
    assert.deepEqual(
      wbAll.worksheets.map((ws) => ws.name),
      ['Ringkasan', 'Sesuai', 'Tidak Sesuai Lokasi', 'Tidak Ada di Lokasi']
    );

    // Deleting staff1 preserves historical report officer name
    const usersRes = await masterClient.request('/api/users');
    const staffRow = usersRes.data.users.find((u) => u.username === 'staff1');
    const delStaff = await masterClient.request(`/api/users/${staffRow.id}`, {
      method: 'DELETE',
    });
    assert.equal(delStaff.status, 200);
    const oldRepAfterDelete = await masterClient.request(
      `/api/reports/${finishedReportSessionId}`
    );
    assert.equal(oldRepAfterDelete.status, 200);
    assert.equal(oldRepAfterDelete.data.report.officer, 'staff1');

    // SQLite online backup produces valid readable DB
    const backupFile = await createDatabaseBackup(
      env.db,
      env.config.backupDir,
      env.config.maxBackups
    );
    assert.ok(fs.existsSync(backupFile));
    const backupDb = new DatabaseSync(backupFile);
    const userCnt = backupDb.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
    assert.ok(Number(userCnt) >= 2);
    backupDb.close();

    // Logout clears session
    const logoutRes = await masterClient.request('/api/auth/logout', { method: 'POST' });
    assert.equal(logoutRes.status, 200);
    const meAfterLogout = await masterClient.request('/api/auth/me');
    assert.equal(meAfterLogout.status, 401);
  });
});
