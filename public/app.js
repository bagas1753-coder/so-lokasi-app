(() => {
  'use strict';

  const state = {
    user: null,
    route: 'so',
    soFilter: 'all',
    soSearch: '',
    soLocations: [],
    activeSession: null,
    masterSearch: '',
    masterLocations: [],
    selectedMasterDetail: null,
    reportSearch: '',
    reportDateFrom: '',
    reportDateTo: '',
    reportStatusFilter: 'pending',
    reports: [],
    validationSchemaWarningShown: false,
    activeReport: null,
    activeReportTab: 'sesuai',
    users: [],
    cameraActive: false,
    html5Qr: null,
    lastCameraScan: { code: '', time: 0 },
    deferredInstallPrompt: null,
    audioCtx: null,
  };

  const els = {
    header: document.getElementById('app-header'),
    headerUserInfo: document.getElementById('header-user-info'),
    desktopNav: document.getElementById('desktop-nav'),
    mobileNav: document.getElementById('mobile-nav'),
    main: document.getElementById('main-content'),
    logoutBtn: document.getElementById('logout-btn'),
    installBtn: document.getElementById('install-pwa-btn'),
    toastContainer: document.getElementById('toast-container'),
    modalBackdrop: document.getElementById('modal-backdrop'),
    modalTitle: document.getElementById('modal-title'),
    modalBody: document.getElementById('modal-body'),
    modalFooter: document.getElementById('modal-footer'),
    modalCloseBtn: document.getElementById('modal-close-btn'),
  };

  /* -------------------- Utilities -------------------- */
  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function uppercaseInputValue(input, removeWhitespace = false) {
    const normalize = (value) => {
      const upperValue = value.toUpperCase();
      return removeWhitespace ? upperValue.replace(/\s+/g, '') : upperValue;
    };
    const upperValue = normalize(input.value);
    if (upperValue === input.value) return;
    const selectionStart = input.selectionStart;
    const selectionEnd = input.selectionEnd;
    const normalizedStart =
      selectionStart === null ? null : normalize(input.value.slice(0, selectionStart)).length;
    const normalizedEnd =
      selectionEnd === null ? null : normalize(input.value.slice(0, selectionEnd)).length;
    input.value = upperValue;
    if (normalizedStart !== null && normalizedEnd !== null) {
      input.setSelectionRange(normalizedStart, normalizedEnd);
    }
  }

  function roleLabel(role) {
    if (role === 'master') return 'Master';
    if (role === 'admin') return 'Admin';
    return 'Staff';
  }

  function roleBadgeClass(role) {
    if (role === 'master') return 'badge-navy';
    if (role === 'admin') return 'badge-blue';
    return 'badge-slate';
  }

  function formatDateTime(str) {
    if (!str) return '-';
    return String(str).replace('T', ' ').slice(0, 16);
  }

  function formatTimeOnly(str) {
    if (!str) return '-';
    const s = String(str);
    return s.length >= 19 ? s.slice(11, 19) : s;
  }

  function showToast(message, type = 'info', duration = 3500) {
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.innerHTML = `<span>${esc(message)}</span>`;
    els.toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, duration);
  }

  function playBeep(kind = 'ok') {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!state.audioCtx) state.audioCtx = new Ctx();
      if (state.audioCtx.state === 'suspended') {
        state.audioCtx.resume().catch(() => {});
      }
      const ctx = state.audioCtx;
      const now = ctx.currentTime;

      if (kind === 'ok') {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(1040, now);
        gain.gain.setValueAtTime(0.14, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.12);
        if (navigator.vibrate) navigator.vibrate(35);
      } else {
        [0, 0.13].forEach((offset) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'square';
          osc.frequency.setValueAtTime(240, now + offset);
          gain.gain.setValueAtTime(0.12, now + offset);
          gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.09);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + offset);
          osc.stop(now + offset + 0.1);
        });
        if (navigator.vibrate) navigator.vibrate([80, 50, 80]);
      }
    } catch {
      // ignore audio errors
    }
  }

  const EYE_OPEN_SVG = `
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2">
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
      <circle cx="12" cy="12" r="3"/>
    </svg>`;
  const EYE_CLOSED_SVG = `
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2">
      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/>
      <line x1="1" y1="1" x2="23" y2="23"/>
    </svg>`;

  function bindPasswordToggle(inputEl, toggleBtn) {
    if (!inputEl || !toggleBtn) return;
    toggleBtn.innerHTML = EYE_OPEN_SVG;
    toggleBtn.setAttribute('aria-label', 'Tampilkan password');
    toggleBtn.addEventListener('click', () => {
      const hidden = inputEl.type === 'password';
      inputEl.type = hidden ? 'text' : 'password';
      toggleBtn.innerHTML = hidden ? EYE_CLOSED_SVG : EYE_OPEN_SVG;
      toggleBtn.setAttribute('aria-label', hidden ? 'Sembunyikan password' : 'Tampilkan password');
    });
  }

  function parseSkuClient(rawText) {
    const tokens = String(rawText ?? '').split(/[\r\n\t,]+/);
    const seen = new Set();
    const skus = [];
    let duplicateInInput = 0;
    for (const token of tokens) {
      const value = token.trim();
      const cleaned = (value.includes('~')
        ? String(value.split('~')[2] ?? '').trim()
        : value
      )
        .replace(/\s+/g, '')
        .toUpperCase();
      if (!cleaned) continue;
      if (seen.has(cleaned)) {
        duplicateInInput += 1;
        continue;
      }
      seen.add(cleaned);
      skus.push(cleaned);
    }
    return { skus, duplicateInInput };
  }

  async function api(path, options = {}) {
    const config = {
      credentials: 'same-origin',
      headers: { ...(options.headers || {}) },
      method: options.method || 'GET',
    };

    if (options.body !== undefined) {
      config.headers['Content-Type'] = 'application/json';
      config.body = JSON.stringify(options.body);
    }

    const res = await fetch(path, config);
    let data = {};
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      data = await res.json().catch(() => ({}));
    }

    if (res.status === 401 && !options.skipAuthRedirect) {
      await stopCamera();
      state.user = null;
      state.activeSession = null;
      renderApp();
      throw Object.assign(new Error(data.error || 'Sesi berakhir, silakan login ulang'), {
        status: 401,
        data,
      });
    }

    if (!res.ok) {
      const err = new Error(data.error || `Permintaan gagal (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }

    return data;
  }

  /* -------------------- Modal Helpers -------------------- */
  function closeModal() {
    els.modalBackdrop.classList.add('hidden');
    els.modalTitle.textContent = '';
    els.modalBody.innerHTML = '';
    els.modalFooter.innerHTML = '';
  }

  function openModal({ title, bodyHtml, footerButtons = [], onReady }) {
    els.modalTitle.textContent = title;
    els.modalBody.innerHTML = bodyHtml;
    els.modalFooter.innerHTML = '';

    footerButtons.forEach((btnCfg) => {
      const btn = document.createElement('button');
      btn.type = btnCfg.type || 'button';
      btn.className = btnCfg.className || 'btn btn-secondary btn-sm';
      btn.textContent = btnCfg.label;
      if (btnCfg.id) btn.id = btnCfg.id;
      btn.addEventListener('click', () => btnCfg.onClick(btn));
      els.modalFooter.appendChild(btn);
    });

    els.modalBackdrop.classList.remove('hidden');
    if (onReady) onReady();
  }

  function confirmDialog({ title, message, confirmLabel = 'Ya, Lanjutkan', confirmClass = 'btn-primary' }) {
    return new Promise((resolve) => {
      openModal({
        title,
        bodyHtml: `<p style="margin:0;color:var(--text);font-size:15px;line-height:1.5;">${esc(message)}</p>`,
        footerButtons: [
          {
            label: 'Batal',
            className: 'btn btn-secondary btn-sm',
            onClick: () => {
              closeModal();
              resolve(false);
            },
          },
          {
            label: confirmLabel,
            className: `btn ${confirmClass} btn-sm`,
            onClick: () => {
              closeModal();
              resolve(true);
            },
          },
        ],
      });
    });
  }

  els.modalCloseBtn.addEventListener('click', closeModal);
  els.modalBackdrop.addEventListener('click', (e) => {
    if (e.target === els.modalBackdrop) closeModal();
  });

  /* -------------------- Camera Scanner -------------------- */
  async function stopCamera() {
    if (state.html5Qr) {
      try {
        if (state.cameraActive) {
          await state.html5Qr.stop();
        }
        state.html5Qr.clear();
      } catch {
        // ignore stop errors
      }
    }
    state.html5Qr = null;
    state.cameraActive = false;
  }

  /* -------------------- Navigation -------------------- */
  function getAllowedNavItems() {
    if (!state.user) return [];
    const items = [
      {
        id: 'so',
        label: 'SO Lokasi',
        icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/><path d="M8 8v8M12 8v8M16 8v8"/></svg>`,
      },
      {
        id: 'laporan',
        label: 'Laporan',
        icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>`,
      },
    ];

    if (state.user.role === 'master' || state.user.role === 'admin') {
      items.push({
        id: 'input',
        label: 'Input Data',
        icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>`,
      });
      items.push({
        id: 'users',
        label: 'Data User',
        icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
      });
    }

    return items;
  }

  function renderNav() {
    const items = getAllowedNavItems();
    const activeTab = state.route.startsWith('so')
      ? 'so'
      : state.route.startsWith('laporan')
      ? 'laporan'
      : state.route;

    els.desktopNav.innerHTML = items
      .map(
        (item) => `
      <button type="button" class="desktop-nav-btn ${activeTab === item.id ? 'active' : ''}" data-nav="${item.id}">
        ${esc(item.label)}
      </button>`
      )
      .join('');

    els.mobileNav.innerHTML = items
      .map(
        (item) => `
      <button type="button" class="mobile-nav-btn ${activeTab === item.id ? 'active' : ''}" data-nav="${item.id}">
        ${item.icon}
        <span>${esc(item.label)}</span>
      </button>`
      )
      .join('');

    document.querySelectorAll('[data-nav]').forEach((btn) => {
      btn.addEventListener('click', () => navigate(btn.dataset.nav));
    });
  }

  async function navigate(targetRoute) {
    await stopCamera();
    const allowed = new Set(getAllowedNavItems().map((x) => x.id));
    if (targetRoute === 'so-scan' || targetRoute === 'laporan-detail') {
      state.route = targetRoute;
    } else if (!allowed.has(targetRoute)) {
      state.route = 'so';
    } else {
      state.route = targetRoute;
    }
    if (state.route !== 'so-scan') {
      state.activeSession = null;
    }
    if (state.route !== 'laporan-detail') {
      state.activeReport = null;
    }
    renderApp();
  }

  /* -------------------- Views -------------------- */
  function renderLoginView() {
    document.body.classList.add('logged-out');
    els.header.classList.add('hidden');
    els.mobileNav.classList.add('hidden');

    els.main.innerHTML = `
      <section class="login-shell">
        <aside class="login-visual" aria-hidden="true">
          <div class="login-visual-grid"></div>
          <div class="login-visual-content">
            <div class="login-visual-icon">
              <svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="1.8">
                <path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/>
                <path d="M7 8v8M11 8v8M14 8v8M17 8v8"/>
              </svg>
            </div>
            <span class="login-visual-kicker">Gudang &amp; Persediaan</span>
            <h2>Kelola Stock Opname<br />lebih cepat dan akurat.</h2>
            <p>Catat hasil scan per lokasi, pantau progres, dan unduh laporan dalam satu aplikasi.</p>
          </div>
        </aside>

        <div class="login-card">
          <div class="login-brand">
            <div class="login-brand-icon">
              <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.2">
                <path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/>
                <path d="M7 8v8M11 8v8M14 8v8M17 8v8"/>
              </svg>
            </div>
            <div>
              <h1 class="login-title">SO Lokasi</h1>
              <p class="login-subtitle">Stock Opname Gudang</p>
            </div>
          </div>

          <div id="login-error" class="alert alert-error hidden" role="alert"></div>

          <form id="login-form" novalidate>
            <div class="field">
              <label for="login-username">Username</label>
              <input id="login-username" name="username" type="text" class="input" placeholder="Masukkan username" autocomplete="username" autocapitalize="none" required />
            </div>
            <div class="field">
              <label for="login-password">Password</label>
              <div class="input-password-wrap">
                <input id="login-password" name="password" type="password" class="input" placeholder="Masukkan password" autocomplete="current-password" required />
                <button type="button" id="login-eye-btn" class="eye-toggle-btn"></button>
              </div>
            </div>
            <button type="submit" id="login-submit-btn" class="btn btn-primary btn-block login-submit">Masuk ke Aplikasi</button>
          </form>
          <p class="login-footer">Sistem Stock Opname &bull; SO Lokasi</p>
        </div>
      </section>
    `;

    const passInput = document.getElementById('login-password');
    const eyeBtn = document.getElementById('login-eye-btn');
    bindPasswordToggle(passInput, eyeBtn);

    const form = document.getElementById('login-form');
    const errBox = document.getElementById('login-error');
    const userInput = document.getElementById('login-username');
    userInput.focus();

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errBox.classList.add('hidden');
      const submitBtn = document.getElementById('login-submit-btn');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Memeriksa...';

      try {
        const res = await api('/api/auth/login', {
          method: 'POST',
          skipAuthRedirect: true,
          body: {
            username: userInput.value.trim(),
            password: passInput.value,
          },
        });
        state.user = res.user;
        state.route = 'so';
        showToast(`Selamat datang, ${res.user.username}`, 'success');
        renderApp();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Masuk';
      }
    });
  }

  /* ---- SO Lokasi List ---- */
  function renderSoListItems() {
    const container = document.getElementById('so-locations-list');
    if (!container) return;

    const search = state.soSearch.trim().toLowerCase();
    const filtered = state.soLocations.filter((loc) => {
      if (search && !loc.code.toLowerCase().includes(search)) return false;
      if (state.soFilter !== 'all' && loc.status !== state.soFilter) return false;
      return true;
    });

    if (filtered.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <p style="margin:0;font-weight:700;">Tidak ada lokasi rak ditemukan</p>
          <p style="margin:6px 0 0;font-size:13px;">${
            state.soLocations.length === 0
              ? 'Belum ada data lokasi. Admin/Master dapat menambahkan melalui menu Input Data.'
              : 'Coba ubah kata kunci pencarian atau filter status.'
          }</p>
        </div>`;
      return;
    }

    const canReleaseOther = state.user.role === 'master' || state.user.role === 'admin';

    container.innerHTML = filtered
      .map((loc) => {
        let badgeHtml = `<span class="badge badge-slate">Belum SO</span>`;
        let metaHtml = `${loc.masterSkuCount} SKU terdaftar di master`;
        let actionLabel = 'Mulai SO';
        let actionClass = 'btn-primary';
        let lockedByOther = false;

        if (loc.status === 'draft' && loc.activeDraft) {
          if (loc.activeDraft.isMine) {
            badgeHtml = `<span class="badge badge-amber">Draft Anda (${loc.activeDraft.scanCount} scan)</span>`;
            metaHtml = `Mulai ${formatDateTime(loc.activeDraft.startedAt)} • ${loc.masterSkuCount} SKU master`;
            actionLabel = 'Lanjutkan SO';
            actionClass = 'btn-success';
          } else {
            lockedByOther = true;
            badgeHtml = `<span class="badge badge-red">Sedang SO (${esc(loc.activeDraft.username)})</span>`;
            metaHtml = `Dikunci sejak ${formatDateTime(loc.activeDraft.startedAt)} • ${loc.activeDraft.scanCount} scan`;
          }
        }
        return `
          <div class="list-card">
            <div class="list-card-top">
              <div>
                <div class="loc-code">${esc(loc.code)}</div>
                <div class="meta-line">${metaHtml}</div>
              </div>
              ${badgeHtml}
            </div>
            <div class="card-actions">
              ${
                lockedByOther
                  ? `<button type="button" class="btn btn-secondary btn-sm" disabled>Terkunci oleh ${esc(
                      loc.activeDraft.username
                    )}</button>
                     ${
                       canReleaseOther
                         ? `<button type="button" class="btn btn-soft-danger btn-sm" data-release-session="${loc.activeDraft.sessionId}" data-loc-code="${esc(
                             loc.code
                           )}" data-owner="${esc(loc.activeDraft.username)}">Lepas Kunci</button>`
                         : ''
                     }`
                  : `<button type="button" class="btn ${actionClass} btn-sm" data-start-loc="${loc.id}">${actionLabel}</button>`
              }
            </div>
          </div>
        `;
      })
      .join('');

    container.querySelectorAll('[data-start-loc]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const locationId = Number(btn.dataset.startLoc);
        btn.disabled = true;
        try {
          const data = await api(`/api/so/locations/${locationId}/start`, { method: 'POST' });
          state.activeSession = data.session;
          state.route = 'so-scan';
          renderApp();
        } catch (err) {
          showToast(err.message, 'error');
          await loadSoLocations();
        }
      });
    });

    container.querySelectorAll('[data-release-session]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sessionId = Number(btn.dataset.releaseSession);
        const locCode = btn.dataset.locCode;
        const owner = btn.dataset.owner;
        const ok = await confirmDialog({
          title: 'Lepas Kunci Draft SO?',
          message: `Lokasi ${locCode} sedang dikerjakan oleh ${owner}. Melepas kunci akan menghapus draft scan sementara yang belum disimpan. Lanjutkan?`,
          confirmLabel: 'Lepas Kunci',
          confirmClass: 'btn-danger',
        });
        if (!ok) return;
        try {
          await api(`/api/so/sessions/${sessionId}/draft`, { method: 'DELETE' });
          showToast(`Kunci lokasi ${locCode} berhasil dilepas`, 'info');
          await loadSoLocations();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  async function loadSoLocations() {
    try {
      const data = await api('/api/so/locations');
      state.soLocations = data.locations;
      renderSoListItems();
    } catch (err) {
      if (err.status !== 401) showToast(err.message, 'error');
    }
  }

  function renderSoListView() {
    els.main.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">SO Lokasi</h1>
          <p class="page-desc">Pilih lokasi rak untuk memulai atau melanjutkan stock opname</p>
        </div>
        <button type="button" id="so-refresh-btn" class="btn btn-secondary btn-sm">Muat Ulang</button>
      </div>

      <div class="search-row">
        <input id="so-search-input" type="search" class="input" placeholder="Cari kode lokasi rak (mis. A-01-03)..." value="${esc(
          state.soSearch
        )}" />
      </div>

      <div class="pill-row" id="so-filter-pills">
        ${[
          ['all', 'Semua'],
          ['belum', 'Belum SO'],
          ['draft', 'Sedang SO'],
        ]
          .map(
            ([val, label]) =>
              `<button type="button" class="filter-pill ${
                state.soFilter === val ? 'active' : ''
              }" data-so-filter="${val}">${label}</button>`
          )
          .join('')}
      </div>

      <div id="so-locations-list" class="item-list">
        <div class="loading-state"><div class="spinner"></div><p>Memuat daftar lokasi...</p></div>
      </div>
    `;

    document.getElementById('so-refresh-btn').addEventListener('click', loadSoLocations);

    const searchInput = document.getElementById('so-search-input');
    searchInput.addEventListener('input', () => {
      state.soSearch = searchInput.value;
      renderSoListItems();
    });

    document.querySelectorAll('[data-so-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.soFilter = btn.dataset.soFilter;
        document.querySelectorAll('[data-so-filter]').forEach((b) =>
          b.classList.toggle('active', b.dataset.soFilter === state.soFilter)
        );
        renderSoListItems();
      });
    });

    loadSoLocations();
  }

  /* ---- SO Scan Screen ---- */
  function renderScanRows(highlightScanId = null, highlightType = '') {
    const listWrap = document.getElementById('scan-list-container');
    const totalHeader = document.getElementById('scan-total-count');
    const totalSticky = document.getElementById('sticky-total-count');
    const session = state.activeSession;
    if (!listWrap || !session) return;

    const count = session.scans.length;
    if (totalHeader) totalHeader.textContent = String(count);
    if (totalSticky) totalSticky.textContent = String(count);

    if (count === 0) {
      listWrap.innerHTML = `
        <div class="empty-state">
          <p style="margin:0;font-weight:700;">Belum ada SKU yang di-scan</p>
          <p style="margin:6px 0 0;font-size:13px;">Scan barcode lewat kamera, scanner Bluetooth, atau ketik SKU lalu tekan Enter.</p>
        </div>`;
      return;
    }

    // Show newest scan at the top while keeping sequence numbers accurate (1..N)
    const reversed = [...session.scans].reverse();
    listWrap.innerHTML = `
      <div class="scan-table-wrap">
        ${reversed
          .map((item) => {
            const flashClass =
              highlightScanId === item.id
                ? highlightType === 'dup'
                  ? 'flash-duplicate'
                  : 'flash-new'
                : '';
            return `
              <div class="scan-row ${flashClass}" data-scan-id="${item.id}">
                <div class="scan-seq">${item.seq}</div>
                <div>
                  <div class="scan-sku">${esc(item.sku)}</div>
                  <div class="scan-time">Scan pukul ${esc(formatTimeOnly(item.scannedAt))}</div>
                </div>
                <button type="button" class="btn btn-soft-danger btn-xs" data-del-scan="${item.id}" data-sku="${esc(
                  item.sku
                )}" aria-label="Hapus ${esc(item.sku)}">Hapus</button>
              </div>
            `;
          })
          .join('')}
      </div>
    `;

    listWrap.querySelectorAll('[data-del-scan]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const scanId = Number(btn.dataset.delScan);
        const sku = btn.dataset.sku;
        btn.disabled = true;
        try {
          await api(`/api/so/sessions/${session.id}/scans/${scanId}`, {
            method: 'DELETE',
          });
          session.scans = session.scans
            .filter((s) => s.id !== scanId)
            .map((s, idx) => ({ ...s, seq: idx + 1 }));
          renderScanRows();
          showToast(`SKU "${sku}" dihapus dari daftar scan`, 'info', 2200);
          document.getElementById('sku-scan-input')?.focus();
        } catch (err) {
          showToast(err.message, 'error');
          btn.disabled = false;
        }
      });
    });
  }

  function renderSoScanView() {
    const session = state.activeSession;
    if (!session) {
      navigate('so');
      return;
    }

    els.main.innerHTML = `
      <div class="page-header">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <button type="button" id="so-back-btn" class="btn btn-secondary btn-sm">&larr; Daftar Lokasi</button>
          <div>
            <div style="display:flex;align-items:center;gap:8px;">
              <h1 class="page-title mono">${esc(session.locationCode)}</h1>
              <span class="badge badge-amber">Draft Auto-Save</span>
            </div>
            <p class="page-desc">Master terdaftar: ${session.masterSkuCount} SKU • Total scan: <strong id="scan-total-count">${session.scans.length}</strong> SKU</p>
          </div>
        </div>
      </div>

      <div id="scan-alert-banner" class="alert hidden" role="status"></div>

      <div class="so-scan-bar">
        <form id="sku-scan-form" autocomplete="off">
          <div class="scan-input-group">
            <input id="sku-scan-input" type="text" class="input" placeholder="Scan barcode otomatis, atau ketik SKU lalu tekan Tambah" autofocus enterkeyhint="done" />
            <button type="submit" class="btn btn-primary">Tambah SKU</button>
          </div>
        </form>
        <div class="scan-tools-row">
          <button type="button" id="toggle-camera-btn" class="btn btn-secondary btn-sm">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/>
              <circle cx="12" cy="13" r="4"/>
            </svg>
            <span>Scan Kamera</span>
          </button>
          <span class="field-hint" style="margin:0;">Mendukung kamera HP, scanner Bluetooth &amp; ketik</span>
        </div>
      </div>

      <div id="camera-panel" class="camera-box hidden">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
          <strong style="font-size:14px;">Kamera Scanner Barcode</strong>
          <button type="button" id="close-camera-btn" class="btn btn-outline-light btn-xs">Tutup Kamera</button>
        </div>
        <div id="qr-reader"></div>
        <div id="camera-status" style="margin-top:8px;font-size:12.5px;color:#cbd5e1;">Arahkan kamera ke barcode atau QR code SKU.</div>
      </div>

      <div id="scan-list-container"></div>

      <div class="sticky-finish-bar">
        <div>
          <div style="font-size:12px;color:var(--text-muted);font-weight:600;">Lokasi <span class="mono">${esc(
            session.locationCode
          )}</span></div>
          <div style="font-size:15px;font-weight:800;">Total: <span id="sticky-total-count">${
            session.scans.length
          }</span> SKU</div>
        </div>
        <div style="display:flex;gap:8px;">
          <button type="button" id="cancel-empty-draft-btn" class="btn btn-secondary btn-sm hidden">Batalkan</button>
          <button type="button" id="finish-so-btn" class="btn btn-success">Save (Selesai)</button>
        </div>
      </div>
    `;

    const scanInput = document.getElementById('sku-scan-input');
    const scanForm = document.getElementById('sku-scan-form');
    const scanBanner = document.getElementById('scan-alert-banner');
    const toggleCamBtn = document.getElementById('toggle-camera-btn');
    const closeCamBtn = document.getElementById('close-camera-btn');
    const camPanel = document.getElementById('camera-panel');
    const camStatus = document.getElementById('camera-status');
    const cancelEmptyBtn = document.getElementById('cancel-empty-draft-btn');

    function syncCancelEmptyVisibility() {
      const canCancel =
        session.scans.length === 0 ||
        state.user.role === 'master' ||
        state.user.role === 'admin';
      cancelEmptyBtn.classList.toggle('hidden', !canCancel);
      cancelEmptyBtn.textContent = session.scans.length === 0 ? 'Batal Sesi' : 'Hapus Draft';
    }
    syncCancelEmptyVisibility();

    function showScanBanner(msg, variant) {
      scanBanner.className = `alert alert-${variant}`;
      scanBanner.textContent = msg;
      scanBanner.classList.remove('hidden');
    }

    let scanBusy = false;
    let scanTimer = null;
    const scanKeyTiming = { startedAt: 0, lastAt: 0, count: 0, totalInterval: 0 };
    const scanQueue = [];
    function resetScanKeyTiming() {
      scanKeyTiming.startedAt = 0;
      scanKeyTiming.lastAt = 0;
      scanKeyTiming.count = 0;
      scanKeyTiming.totalInterval = 0;
    }

    async function submitSku(rawSku) {
      const cleaned = String(rawSku ?? '').trim().toUpperCase();
      if (!cleaned) {
        scanInput.focus();
        return;
      }
      if (scanBusy) {
        scanQueue.push(cleaned);
        return;
      }
      scanBusy = true;

      try {
        const res = await api(`/api/so/sessions/${session.id}/scans`, {
          method: 'POST',
          body: { sku: cleaned },
        });
        session.scans.push(res.scan);
        playBeep('ok');
        showScanBanner(`Tersimpan: ${res.scan.sku} (Total ${res.totalScans} SKU)`, 'success');
        renderScanRows(res.scan.id, 'new');
        syncCancelEmptyVisibility();
      } catch (err) {
        playBeep('warn');
        if (err.data && err.data.duplicate) {
          showScanBanner(err.message, 'warning');
          showToast(err.message, 'warning', 2600);
          renderScanRows(err.data.existingScan?.id || null, 'dup');
        } else {
          showScanBanner(err.message, 'error');
          showToast(err.message, 'error');
        }
      } finally {
        scanBusy = false;
        scanInput.focus();
        if (scanQueue.length > 0) submitSku(scanQueue.shift());
      }
    }

    scanForm.addEventListener('submit', (e) => {
      e.preventDefault();
      clearTimeout(scanTimer);
      const rawSku = scanInput.value;
      scanInput.value = '';
      resetScanKeyTiming();
      submitSku(rawSku);
    });

    scanInput.addEventListener('keydown', (e) => {
      if (e.key.length === 1) {
        const now = performance.now();
        const interval = scanKeyTiming.lastAt ? now - scanKeyTiming.lastAt : 0;
        if (!scanKeyTiming.lastAt || interval > 120) {
          scanKeyTiming.startedAt = now;
          scanKeyTiming.count = 1;
          scanKeyTiming.totalInterval = 0;
        } else {
          scanKeyTiming.count += 1;
          scanKeyTiming.totalInterval += interval;
        }
        scanKeyTiming.lastAt = now;
      } else if (!['Shift', 'Control', 'Alt'].includes(e.key)) {
        resetScanKeyTiming();
      }
    });

    scanInput.addEventListener('input', () => {
      uppercaseInputValue(scanInput, true);
      clearTimeout(scanTimer);
      scanTimer = setTimeout(() => {
        const isScannerInput =
          scanKeyTiming.count >= 4 &&
          scanKeyTiming.lastAt - scanKeyTiming.startedAt <= 1200 &&
          scanKeyTiming.totalInterval / (scanKeyTiming.count - 1) <= 35;
        resetScanKeyTiming();
        if (!isScannerInput) return;

        const rawSku = scanInput.value;
        scanInput.value = '';
        submitSku(rawSku);
      }, 180);
    });

    async function startCamera() {
      if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        camPanel.classList.remove('hidden');
        camStatus.textContent =
          'Kamera tidak dapat dibuka pada koneksi non-HTTPS di luar localhost. Gunakan HTTPS atau scanner Bluetooth/ketik manual.';
        showToast('Akses kamera membutuhkan HTTPS di browser HP', 'warning', 4500);
        return;
      }
      if (typeof window.Html5Qrcode === 'undefined') {
        showToast('Library kamera belum termuat, muat ulang halaman.', 'error');
        return;
      }

      camPanel.classList.remove('hidden');
      camStatus.textContent = 'Mengaktifkan kamera belakang...';

      try {
        await stopCamera();
        const qr = new window.Html5Qrcode('qr-reader');
        state.html5Qr = qr;

        await qr.start(
          { facingMode: 'environment' },
          {
            fps: 10,
            qrbox: { width: 250, height: 130 },
            aspectRatio: 1.5,
          },
          (decodedText) => {
            const now = Date.now();
            if (
              state.lastCameraScan.code === decodedText &&
              now - state.lastCameraScan.time < 1600
            ) {
              return;
            }
            state.lastCameraScan = { code: decodedText, time: now };
            camStatus.textContent = `Terbaca: ${decodedText}`;
            submitSku(decodedText);
          },
          () => {}
        );
        state.cameraActive = true;
        camStatus.textContent = 'Kamera aktif. Arahkan ke barcode SKU.';
      } catch (err) {
        state.cameraActive = false;
        const errorMessage = String(err?.message || err);
        if (err?.name === 'NotAllowedError' || /NotAllowedError|permission denied/i.test(errorMessage)) {
          camStatus.textContent =
            'Izin kamera ditolak. Izinkan Kamera untuk situs ini melalui setelan situs browser, lalu coba lagi.';
          showToast(
            'Buka setelan situs di browser, ubah izin Kamera menjadi Izinkan, lalu tekan Scan Kamera lagi.',
            'warning',
            6500
          );
          return;
        }
        camStatus.textContent = `Gagal membuka kamera: ${errorMessage}`;
      }
    }

    toggleCamBtn.addEventListener('click', () => {
      if (state.cameraActive) {
        stopCamera().then(() => camPanel.classList.add('hidden'));
      } else {
        startCamera();
      }
    });

    closeCamBtn.addEventListener('click', () => {
      stopCamera().then(() => {
        camPanel.classList.add('hidden');
        scanInput.focus();
      });
    });

    document.getElementById('so-back-btn').addEventListener('click', () => {
      showToast('Draft scan tersimpan otomatis. Anda dapat melanjutkannya kapan saja.', 'info', 2500);
      navigate('so');
    });

    cancelEmptyBtn.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Batalkan Draft SO?',
        message:
          session.scans.length === 0
            ? `Batalkan sesi SO lokasi ${session.locationCode} dan lepas kunci lokasi?`
            : `Hapus draft SO lokasi ${session.locationCode} beserta ${session.scans.length} SKU yang sudah di-scan?`,
        confirmLabel: 'Ya, Batalkan Draft',
        confirmClass: 'btn-danger',
      });
      if (!ok) return;
      try {
        await api(`/api/so/sessions/${session.id}/draft`, { method: 'DELETE' });
        showToast(`Draft lokasi ${session.locationCode} dibatalkan`, 'info');
        navigate('so');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('finish-so-btn').addEventListener('click', async () => {
      const total = session.scans.length;
      const ok = await confirmDialog({
        title: 'Konfirmasi Selesai SO',
        message: `Selesaikan SO lokasi ${session.locationCode}? Total ${total} SKU`,
        confirmLabel: 'Ya, Save & Selesai',
        confirmClass: 'btn-success',
      });
      if (!ok) {
        scanInput.focus();
        return;
      }

      const finishBtn = document.getElementById('finish-so-btn');
      finishBtn.disabled = true;
      finishBtn.textContent = 'Menyimpan...';

      try {
        await stopCamera();
        const result = await api(`/api/so/sessions/${session.id}/finish`, { method: 'POST' });
        showToast(`SO lokasi ${result.locationCode} selesai disimpan`, 'success');
        await openReportDetail(result.sessionId);
      } catch (err) {
        showToast(err.message, 'error');
        finishBtn.disabled = false;
        finishBtn.textContent = 'Save (Selesai)';
      }
    });

    renderScanRows();
    setTimeout(() => scanInput.focus(), 50);
  }

  /* ---- Laporan List & Detail ---- */
  function buildReportQueryParams() {
    const params = new URLSearchParams();
    if (state.reportSearch.trim()) params.set('search', state.reportSearch.trim());
    if (state.reportDateFrom) params.set('dateFrom', state.reportDateFrom);
    if (state.reportDateTo) params.set('dateTo', state.reportDateTo);
    const qs = params.toString();
    return qs ? `?${qs}` : '';
  }

  function getReportValidationSummary(report) {
    const validation = report?.summary?.validation;
    if (validation) return validation;

    const { items } = report || {};
    if (!Array.isArray(items?.tidakSesuai) || !Array.isArray(items?.tidakAda)) {
      return null;
    }

    const findings = [...items.tidakSesuai, ...items.tidakAda];
    const validated = findings.filter(
      (item) => typeof item.note === 'string' && item.note.trim()
    ).length;
    return {
      validated,
      pending: findings.length - validated,
      percentage: findings.length === 0 ? 100 : Math.round((validated / findings.length) * 100),
    };
  }

  function getReportMasterSkus(report) {
    if (Array.isArray(report?.masterSkus) && report.masterSkus.length > 0) {
      return report.masterSkus;
    }

    const sesuaiSkus = Array.isArray(report?.items?.sesuai)
      ? report.items.sesuai.map((item) => item.sku)
      : [];
    const tidakAdaSkus = Array.isArray(report?.items?.tidakAda)
      ? report.items.tidakAda.map((item) => item.sku)
      : [];
    return [...sesuaiSkus, ...tidakAdaSkus];
  }

  function renderReportListItems() {
    const container = document.getElementById('reports-list-container');
    if (!container) return;

    const isDone = state.reportStatusFilter === 'done';
    const visibleReports = state.reports.filter((report) =>
      isDone ? report.isValidated : !report.isValidated
    );

    if (visibleReports.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <p style="margin:0;font-weight:700;">${
            state.reports.length === 0
              ? 'Belum ada laporan SO'
              : isDone
              ? 'Belum ada laporan Done Revisi'
              : 'Semua laporan sudah divalidasi'
          }</p>
          ${
            state.reports.length === 0
              ? '<p style="margin:6px 0 0;font-size:13px;">Laporan akan muncul setelah sesi SO diselesaikan dengan Save.</p>'
              : ''
          }
        </div>`;
      return;
    }

    container.innerHTML = visibleReports
      .map((rep) => {
        const validation = getReportValidationSummary(rep);
        return `
      <div class="list-card clickable" data-open-report="${rep.sessionId}">
        <div class="list-card-top">
          <div>
            <div class="loc-code">${esc(rep.locationCode)}</div>
            <div class="meta-line">${esc(formatDateTime(rep.finishedAt))} • Petugas: <strong>${esc(
              rep.officer
            )}</strong></div>
            ${
              rep.isValidated
                ? `<div class="meta-line">Divalidasi ${esc(
                    formatDateTime(rep.validatedAt)
                  )} • <strong>${esc(rep.validatedBy)}</strong></div>`
                : ''
            }
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="badge ${
              rep.isValidated ? 'badge-green' : 'badge-amber'
            }">${rep.isValidated ? 'Done Revisi' : 'Belum Revisi'}</span>
            <span class="badge badge-slate">Total Scan: ${rep.summary.totalScanned}</span>
            ${
              !rep.isValidated &&
              (state.user.role === 'admin' || state.user.role === 'master')
                ? `<button type="button" class="btn btn-success btn-sm" data-report-done="${rep.sessionId}">Done</button>`
                : ''
            }
          </div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          <span class="badge badge-green">Sesuai: ${rep.summary.sesuai}</span>
          <span class="badge badge-amber">Tidak Sesuai: ${rep.summary.tidakSesuai}</span>
          <span class="badge badge-red">Tidak Ada: ${rep.summary.tidakAda}</span>
          ${
            validation
              ? `<span class="badge badge-blue">Validasi: ${validation.percentage}%</span>
                 <span class="badge badge-green">Sudah divalidasi: ${validation.validated}</span>
                 <span class="badge badge-amber">Belum divalidasi: ${validation.pending}</span>`
              : '<span class="badge badge-amber" title="Perbarui server untuk memuat data validasi">Data validasi belum tersedia</span>'
          }
        </div>
      </div>`
      })
      .join('');

    container.querySelectorAll('[data-open-report]').forEach((card) => {
      card.addEventListener('click', () => {
        openReportDetail(Number(card.dataset.openReport));
      });
    });

    container.querySelectorAll('[data-report-done]').forEach((button) => {
      button.addEventListener('click', async (event) => {
        event.stopPropagation();
        const report = visibleReports.find(
          (item) => item.sessionId === Number(button.dataset.reportDone)
        );
        if (!report) return;

        const confirmed = await confirmDialog({
          title: 'Tandai laporan selesai?',
          message: `Laporan lokasi ${report.locationCode} akan dipindahkan ke Done Revisi.`,
          confirmLabel: 'Done',
          confirmClass: 'btn-success',
        });
        if (!confirmed) return;

        button.disabled = true;
        button.textContent = 'Menyimpan...';
        try {
          const data = await api(`/api/reports/${report.sessionId}/done`, {
            method: 'PATCH',
          });
          Object.assign(report, {
            isValidated: data.report.isValidated,
            validatedAt: data.report.validatedAt,
            validatedBy: data.report.validatedBy,
          });
          state.reportStatusFilter = 'done';
          document.querySelectorAll('[data-report-status]').forEach((tab) =>
            tab.classList.toggle('active', tab.dataset.reportStatus === 'done')
          );
          renderReportListItems();
          showToast(`Laporan ${report.locationCode} dipindahkan ke Done Revisi`, 'success');
        } catch (err) {
          button.disabled = false;
          button.textContent = 'Done';
          showToast(err.message, 'error');
        }
      });
    });
  }

  async function loadReports() {
    try {
      const qs = buildReportQueryParams();
      const data = await api(`/api/reports${qs}`);
      state.reports = data.reports;
      if (
        !state.validationSchemaWarningShown &&
        state.reports.some((report) => !getReportValidationSummary(report))
      ) {
        showToast(
          'Data validasi belum tersedia dari server. Restart server aplikasi untuk memuat pembaruan.',
          'warning'
        );
        state.validationSchemaWarningShown = true;
      }
      renderReportListItems();
    } catch (err) {
      if (err.status !== 401) showToast(err.message, 'error');
    }
  }

  async function openReportDetail(sessionId) {
    try {
      const data = await api(`/api/reports/${sessionId}`);
      state.activeReport = data.report;
      state.activeReportTab = 'sesuai';
      state.route = 'laporan-detail';
      renderApp();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function renderReportListView() {
    els.main.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">Laporan SO</h1>
          <p class="page-desc">Hasil stock opname terakhir per lokasi rak</p>
        </div>
        <button type="button" id="download-all-reports-btn" class="btn btn-primary btn-sm">Download Semua (.xlsx)</button>
      </div>

      <div class="card" style="padding:12px;">
        <div class="search-row">
          <input id="report-search-input" type="search" class="input" placeholder="Cari lokasi, petugas, atau SKU..." value="${esc(
            state.reportSearch
          )}" />
        </div>
        <div class="date-filter-grid">
          <div class="field" style="margin:0;">
            <label for="report-date-from">Dari Tanggal</label>
            <input id="report-date-from" type="date" class="input" value="${esc(state.reportDateFrom)}" />
          </div>
          <div class="field" style="margin:0;">
            <label for="report-date-to">Sampai Tanggal</label>
            <input id="report-date-to" type="date" class="input" value="${esc(state.reportDateTo)}" />
          </div>
        </div>
      </div>

      <div class="tab-bar">
        <button type="button" class="tab-btn ${
          state.reportStatusFilter === 'pending' ? 'active' : ''
        }" data-report-status="pending">Belum Revisi</button>
        <button type="button" class="tab-btn ${
          state.reportStatusFilter === 'done' ? 'active' : ''
        }" data-report-status="done">Done Revisi</button>
      </div>

      <div id="reports-list-container" class="item-list">
        <div class="loading-state"><div class="spinner"></div><p>Memuat laporan...</p></div>
      </div>
    `;

    const searchInput = document.getElementById('report-search-input');
    const dateFromInput = document.getElementById('report-date-from');
    const dateToInput = document.getElementById('report-date-to');

    document.querySelectorAll('[data-report-status]').forEach((tab) => {
      tab.addEventListener('click', () => {
        state.reportStatusFilter = tab.dataset.reportStatus;
        document.querySelectorAll('[data-report-status]').forEach((item) =>
          item.classList.toggle('active', item === tab)
        );
        renderReportListItems();
      });
    });

    let timer = null;
    function scheduleReload() {
      clearTimeout(timer);
      timer = setTimeout(loadReports, 180);
    }

    searchInput.addEventListener('input', () => {
      state.reportSearch = searchInput.value;
      scheduleReload();
    });
    dateFromInput.addEventListener('change', () => {
      state.reportDateFrom = dateFromInput.value;
      loadReports();
    });
    dateToInput.addEventListener('change', () => {
      state.reportDateTo = dateToInput.value;
      loadReports();
    });

    document.getElementById('download-all-reports-btn').addEventListener('click', () => {
      if (state.reports.length === 0) {
        showToast('Tidak ada laporan untuk diunduh', 'warning');
        return;
      }
      window.location.href = `/api/reports/export/all${buildReportQueryParams()}`;
    });

    loadReports();
  }

  function renderReportTabContent() {
    const rep = state.activeReport;
    const container = document.getElementById('report-tab-content');
    if (!rep || !container) return;
    const masterSkus = getReportMasterSkus(rep);

    if (state.activeReportTab === 'master_skus') {
      if (masterSkus.length === 0) {
        container.innerHTML = `<div class="empty-state">Tidak ada SKU master yang terdaftar untuk lokasi ini.</div>`;
        return;
      }
      container.innerHTML = `
        <div class="data-table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>No</th><th>SKU Input Data (Master)</th></tr>
            </thead>
            <tbody>
              ${masterSkus
                .map(
                  (sku, i) => `
                <tr>
                  <td>${i + 1}</td>
                  <td class="mono" style="font-weight:700;">${esc(sku)}</td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>`;
    } else if (state.activeReportTab === 'sesuai') {
      if (rep.items.sesuai.length === 0) {
        container.innerHTML = `<div class="empty-state">Tidak ada SKU berstatus Sesuai.</div>`;
        return;
      }
      container.innerHTML = `
        <div class="data-table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>No</th><th>SKU Input</th><th>Keterangan</th></tr>
            </thead>
            <tbody>
              ${rep.items.sesuai
                .map(
                  (it, i) => `
                <tr>
                  <td>${i + 1}</td>
                  <td class="mono" style="font-weight:700;">${esc(it.sku)}</td>
                  <td><span class="badge badge-green">${esc(it.keterangan)}</span></td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>`;
    } else if (state.activeReportTab === 'tidak_sesuai') {
      if (rep.items.tidakSesuai.length === 0) {
        container.innerHTML = `<div class="empty-state">Tidak ada SKU berstatus Tidak Sesuai Lokasi.</div>`;
        return;
      }
      container.innerHTML = `
        <div class="data-table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>SKU Input</th><th>Lokasi Seharusnya</th><th>Keterangan</th><th>Note</th></tr>
            </thead>
            <tbody>
              ${rep.items.tidakSesuai
                .map(
                  (it) => `
                <tr>
                  <td class="mono" style="font-weight:700;">${esc(it.sku)}</td>
                  <td>${
                    it.expectedLocation
                      ? `<span class="badge badge-blue mono">${esc(it.expectedLocation)}</span>`
                      : '<span style="color:var(--text-soft);">-</span>'
                  }</td>
                  <td><span class="badge badge-amber">${esc(it.keterangan)}</span></td>
                  <td>${it.note
                    ? `<span>${esc(it.note)}</span>`
                    : `
                    <div class="search-row" style="margin:0;gap:6px;min-width:240px;">
                      <input type="text" class="input" maxlength="500" placeholder="Tulis note..." data-report-note="${it.id}" />
                      <button type="button" class="btn btn-primary btn-xs" data-save-report-note="${
                        it.id
                      }">Simpan</button>
                    </div>`}
                  </td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>`;
    } else {
      if (rep.items.tidakAda.length === 0) {
        container.innerHTML = `<div class="empty-state">Semua SKU master ditemukan di lokasi ini.</div>`;
        return;
      }
      container.innerHTML = `
        <div class="data-table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>No</th><th>SKU Input</th><th>SKU Master</th><th>Keterangan</th><th>Note</th></tr>
            </thead>
            <tbody>
              ${rep.items.tidakAda
                .map(
                  (it, i) => `
                <tr>
                  <td>${i + 1}</td>
                  <td style="color:var(--text-soft);">-</td>
                  <td class="mono" style="font-weight:700;">${esc(it.sku)}</td>
                  <td><span class="badge badge-red">${esc(it.keterangan)}</span></td>
                  <td>${it.note
                    ? `<span>${esc(it.note)}</span>`
                    : `
                    <div class="search-row" style="margin:0;gap:6px;min-width:240px;">
                      <input type="text" class="input" maxlength="500" placeholder="Tulis note..." data-report-note="${it.id}" />
                      <button type="button" class="btn btn-primary btn-xs" data-save-report-note="${
                        it.id
                      }">Simpan</button>
                    </div>`}
                  </td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>`;
    }

    container.querySelectorAll('[data-save-report-note]').forEach((button) => {
      button.addEventListener('click', async () => {
        const resultId = Number(button.dataset.saveReportNote);
        const input = container.querySelector(`[data-report-note="${resultId}"]`);
        button.disabled = true;
        button.textContent = 'Menyimpan...';
        try {
          const result = await api(
            `/api/reports/${rep.sessionId}/items/${resultId}/note`,
            {
              method: 'PATCH',
              body: { note: input.value },
            }
          );
          const item = [...rep.items.tidakSesuai, ...rep.items.tidakAda].find(
            (entry) => entry.id === result.id
          );
          if (item) item.note = result.note;
          const validation = getReportValidationSummary(rep);
          if (validation) {
            rep.summary.validation = validation;
            const listedReport = state.reports.find(
              (report) => report.sessionId === rep.sessionId
            );
            if (listedReport) listedReport.summary.validation = validation;
          }
          renderReportDetailView();
          showToast(`Note untuk SKU "${item?.sku || ''}" tersimpan`, 'success');
        } catch (err) {
          button.textContent = 'Simpan';
          button.disabled = false;
          showToast(err.message, 'error');
        }
      });
    });
  }

  function renderReportDetailView() {
    const rep = state.activeReport;
    if (!rep) {
      navigate('laporan');
      return;
    }
    const validation = getReportValidationSummary(rep);

    els.main.innerHTML = `
      <div class="page-header">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <button type="button" id="rep-back-btn" class="btn btn-secondary btn-sm">&larr; Daftar Laporan</button>
          <div>
            <h1 class="page-title mono">Laporan ${esc(rep.locationCode)}</h1>
            <p class="page-desc">${esc(formatDateTime(rep.finishedAt))} • Petugas: <strong>${esc(
              rep.officer
            )}</strong></p>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" id="download-xlsx-btn" class="btn btn-success btn-sm">Download Excel (.xlsx)</button>
          <button type="button" id="download-csv-btn" class="btn btn-secondary btn-sm">Download CSV</button>
        </div>
      </div>

      <div class="stats-grid">
        <div class="stat-box">
          <div class="stat-value" style="color:var(--success);">${rep.summary.sesuai}</div>
          <div class="stat-label">Sesuai</div>
        </div>
        <div class="stat-box">
          <div class="stat-value" style="color:var(--warning);">${rep.summary.tidakSesuai}</div>
          <div class="stat-label">Tidak Sesuai</div>
        </div>
        <div class="stat-box">
          <div class="stat-value" style="color:var(--danger);">${rep.summary.tidakAda}</div>
          <div class="stat-label">Tidak Ada</div>
        </div>
      </div>

      <div class="stats-grid">
        <div class="stat-box">
          <div class="stat-value" style="color:var(--success);">${validation?.validated ?? '-'}</div>
          <div class="stat-label">Sudah divalidasi</div>
        </div>
        <div class="stat-box">
          <div class="stat-value" style="color:var(--warning);">${validation?.pending ?? '-'}</div>
          <div class="stat-label">Belum divalidasi</div>
        </div>
        <div class="stat-box">
          <div class="stat-value" style="color:var(--primary);">${validation ? `${validation.percentage}%` : '-'}</div>
          <div class="stat-label">${validation ? 'Persentase validasi' : 'Data validasi belum tersedia'}</div>
        </div>
      </div>

      <div class="tab-bar report-tab-bar">
        <button type="button" class="tab-btn ${
          state.activeReportTab === 'sesuai' ? 'active' : ''
        }" data-rep-tab="sesuai">Sesuai (${rep.summary.sesuai})</button>
        <button type="button" class="tab-btn ${
          state.activeReportTab === 'tidak_sesuai' ? 'active' : ''
        }" data-rep-tab="tidak_sesuai">Tidak Sesuai (${rep.summary.tidakSesuai})</button>
        <button type="button" class="tab-btn ${
          state.activeReportTab === 'tidak_ada' ? 'active' : ''
        }" data-rep-tab="tidak_ada">Tidak Ada (${rep.summary.tidakAda})</button>
        <button type="button" class="tab-btn ${
          state.activeReportTab === 'master_skus' ? 'active' : ''
        }" data-rep-tab="master_skus">SKU Input Data (${getReportMasterSkus(rep).length})</button>
      </div>

      <div id="report-tab-content"></div>
    `;

    document.getElementById('rep-back-btn').addEventListener('click', () => navigate('laporan'));
    document.getElementById('download-xlsx-btn').addEventListener('click', () => {
      window.location.href = `/api/reports/${rep.sessionId}/export?format=xlsx`;
    });
    document.getElementById('download-csv-btn').addEventListener('click', () => {
      window.location.href = `/api/reports/${rep.sessionId}/export?format=csv`;
    });

    document.querySelectorAll('[data-rep-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeReportTab = btn.dataset.repTab;
        document.querySelectorAll('[data-rep-tab]').forEach((b) =>
          b.classList.toggle('active', b.dataset.repTab === state.activeReportTab)
        );
        renderReportTabContent();
      });
    });

    renderReportTabContent();
  }

  /* ---- Input Data (Admin & Master) ---- */
  function renderMasterLocationList() {
    const container = document.getElementById('master-locations-list');
    if (!container) return;

    const q = state.masterSearch.trim().toLowerCase();
    const filtered = state.masterLocations.filter((l) => !q || l.code.toLowerCase().includes(q));

    if (filtered.length === 0) {
      container.innerHTML = `<div class="empty-state">Belum ada lokasi master terdaftar.</div>`;
      return;
    }

    container.innerHTML = filtered
      .map(
        (loc) => `
      <div class="list-card">
        <div class="list-card-top">
          <div>
            <div class="loc-code">${esc(loc.code)}</div>
            <div class="meta-line">${loc.skuCount} SKU terdaftar</div>
          </div>
          <div class="card-actions">
            <button type="button" class="btn btn-secondary btn-xs" data-inspect-loc="${loc.id}">Lihat / Koreksi SKU</button>
            <button type="button" class="btn btn-soft-danger btn-xs" data-delete-loc="${loc.id}" data-loc-code="${esc(
              loc.code
            )}">Hapus Lokasi</button>
          </div>
        </div>
      </div>`
      )
      .join('');

    container.querySelectorAll('[data-inspect-loc]').forEach((btn) => {
      btn.addEventListener('click', () => openMasterLocationSkuModal(Number(btn.dataset.inspectLoc)));
    });

    container.querySelectorAll('[data-delete-loc]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const locId = Number(btn.dataset.deleteLoc);
        const code = btn.dataset.locCode;
        const ok = await confirmDialog({
          title: 'Hapus Lokasi Master?',
          message: `Hapus lokasi ${code} beserta seluruh SKU master di dalamnya?`,
          confirmLabel: 'Hapus',
          confirmClass: 'btn-danger',
        });
        if (!ok) return;
        try {
          await api(`/api/master/locations/${locId}`, { method: 'DELETE' });
          showToast(`Lokasi ${code} berhasil dihapus`, 'info');
          await loadMasterLocations();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  async function openMasterLocationSkuModal(locationId, skuSearch = '') {
    try {
      const detail = await api(`/api/master/locations/${locationId}?search=${encodeURIComponent(skuSearch)}`);
      const renderRows = (items) =>
        items.length === 0
          ? `<div class="empty-state">Tidak ada SKU terdaftar di lokasi ini.</div>`
          : `<div class="data-table-wrap" style="max-height:340px;overflow-y:auto;">
              <table class="data-table">
                <thead><tr><th>SKU</th><th style="width:170px;">Aksi</th></tr></thead>
                <tbody>
                  ${items
                    .map(
                      (s) => `
                    <tr>
                      <td class="mono" style="font-weight:700;">${esc(s.sku)}</td>
                      <td>
                        <button type="button" class="btn btn-secondary btn-xs" data-edit-master-sku="${s.id}" data-sku="${esc(
                        s.sku
                      )}">Edit</button>
                        <button type="button" class="btn btn-soft-danger btn-xs" data-del-master-sku="${s.id}" data-sku="${esc(
                        s.sku
                      )}">Hapus</button>
                      </td>
                    </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>`;

      openModal({
        title: `SKU Master: ${detail.location.code} (${detail.skus.length})`,
        bodyHtml: `
          <div class="search-row">
            <input id="modal-add-sku" type="text" class="input mono" placeholder="Tambah SKU baru..." />
            <button type="button" id="modal-add-sku-btn" class="btn btn-primary btn-sm">Tambah</button>
          </div>
          <div class="field">
            <input id="modal-sku-search" type="search" class="input" placeholder="Cari SKU di lokasi ini..." value="${esc(
              skuSearch
            )}" />
          </div>
          <div id="modal-sku-table-wrap">${renderRows(detail.skus)}</div>
        `,
        footerButtons: [
          {
            label: 'Tutup',
            className: 'btn btn-secondary btn-sm',
            onClick: closeModal,
          },
        ],
        onReady: () => {
          const searchEl = document.getElementById('modal-sku-search');
          const tableWrap = document.getElementById('modal-sku-table-wrap');
          const addInput = document.getElementById('modal-add-sku');
          const addBtn = document.getElementById('modal-add-sku-btn');

          addBtn.addEventListener('click', async () => {
            const sku = addInput.value.trim();
            if (!sku) {
              showToast('Masukkan SKU yang ingin ditambahkan', 'error');
              addInput.focus();
              return;
            }
            addBtn.disabled = true;
            try {
              await api('/api/master/locations', {
                method: 'POST',
                body: { locationCode: detail.location.code, skus: sku },
              });
              showToast(`SKU "${sku}" ditambahkan ke ${detail.location.code}`, 'success');
              addInput.value = '';
              await loadMasterLocations();
              await openMasterLocationSkuModal(locationId, searchEl.value);
            } catch (err) {
              showToast(err.message, 'error');
              addBtn.disabled = false;
            }
          });

          function bindActionButtons() {
            tableWrap.querySelectorAll('[data-edit-master-sku]').forEach((btn) => {
              btn.addEventListener('click', async () => {
                const skuId = Number(btn.dataset.editMasterSku);
                const oldSku = btn.dataset.sku;
                const sku = window.prompt(`Edit SKU lama: ${oldSku}`, oldSku);
                if (sku === null) return;
                const newSku = sku.trim();
                if (!newSku) {
                  showToast('SKU baru tidak boleh kosong', 'error');
                  return;
                }
                if (newSku === oldSku) return;
                btn.disabled = true;
                try {
                  await api(`/api/master/locations/${locationId}/skus/${skuId}`, {
                    method: 'PUT',
                    body: { sku: newSku },
                  });
                  showToast(`SKU "${oldSku}" diubah menjadi "${newSku}"`, 'success');
                  await loadMasterLocations();
                  await openMasterLocationSkuModal(locationId, searchEl.value);
                } catch (err) {
                  showToast(err.message, 'error');
                  btn.disabled = false;
                }
              });
            });

            tableWrap.querySelectorAll('[data-del-master-sku]').forEach((btn) => {
              btn.addEventListener('click', async () => {
                const skuId = Number(btn.dataset.delMasterSku);
                const sku = btn.dataset.sku;
                btn.disabled = true;
                try {
                  await api(`/api/master/locations/${locationId}/skus/${skuId}`, {
                    method: 'DELETE',
                  });
                  showToast(`SKU "${sku}" dihapus dari ${detail.location.code}`, 'info');
                  await loadMasterLocations();
                  await openMasterLocationSkuModal(locationId, searchEl.value);
                } catch (err) {
                  showToast(err.message, 'error');
                  btn.disabled = false;
                }
              });
            });
          }

          searchEl.addEventListener('input', () => {
            const q = searchEl.value.trim().toLowerCase();
            const filtered = detail.skus.filter((s) => !q || s.sku.toLowerCase().includes(q));
            tableWrap.innerHTML = renderRows(filtered);
            bindActionButtons();
          });

          bindActionButtons();
        },
      });
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function loadMasterLocations() {
    try {
      const data = await api('/api/master/locations');
      state.masterLocations = data.locations;
      renderMasterLocationList();
    } catch (err) {
      if (err.status !== 401) showToast(err.message, 'error');
    }
  }

  function renderMasterInputView() {
    els.main.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">Input Data Master Lokasi</h1>
          <p class="page-desc">Daftarkan SKU yang seharusnya berada di setiap lokasi rak</p>
        </div>
      </div>

      <div class="card">
        <div id="master-save-feedback" class="alert hidden"></div>
        <form id="master-input-form">
          <div class="field">
            <label for="master-location-code">Lokasi Rak</label>
            <input id="master-location-code" type="text" class="input mono" placeholder="Contoh: A-01-03" required />
          </div>
          <div class="field">
            <label for="master-sku-textarea">Daftar SKU (Copy-paste dari Excel / pisah baris, tab, atau koma)</label>
            <textarea id="master-sku-textarea" class="textarea mono" placeholder="SKU-001&#10;SKU-002&#10;SKU-003" required></textarea>
          </div>
          <div class="preview-strip">
            <div>
              Pratinjau: <strong id="master-preview-count">0</strong> SKU unik
              <span id="master-preview-dups" style="color:var(--text-soft);"></span>
            </div>
            <label class="btn btn-secondary btn-xs" style="cursor:pointer;">
              Impor File .txt/.csv
              <input id="master-file-input" type="file" accept=".txt,.csv" class="hidden" />
            </label>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="submit" id="master-save-btn" class="btn btn-primary">Save</button>
            <button type="button" id="master-clear-btn" class="btn btn-secondary">Bersihkan</button>
          </div>
        </form>
      </div>
    `;

    const locInput = document.getElementById('master-location-code');
    const skuArea = document.getElementById('master-sku-textarea');
    const previewCount = document.getElementById('master-preview-count');
    const previewDups = document.getElementById('master-preview-dups');
    const feedback = document.getElementById('master-save-feedback');
    const fileInput = document.getElementById('master-file-input');

    function updatePreview() {
      const parsed = parseSkuClient(skuArea.value);
      previewCount.textContent = String(parsed.skus.length);
      previewDups.textContent =
        parsed.duplicateInInput > 0 ? `(${parsed.duplicateInInput} duplikat input dihapus)` : '';
    }

    skuArea.addEventListener('input', () => {
      uppercaseInputValue(skuArea);
      updatePreview();
    });

    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      const text = (await file.text()).toUpperCase();
      skuArea.value = skuArea.value ? `${skuArea.value}\n${text}` : text;
      updatePreview();
      fileInput.value = '';
    });

    document.getElementById('master-clear-btn').addEventListener('click', () => {
      skuArea.value = '';
      updatePreview();
      feedback.classList.add('hidden');
    });

    document.getElementById('master-input-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      feedback.classList.add('hidden');
      const saveBtn = document.getElementById('master-save-btn');
      saveBtn.disabled = true;
      saveBtn.textContent = 'Menyimpan...';

      try {
        const res = await api('/api/master/locations', {
          method: 'POST',
          body: {
            locationCode: locInput.value.trim(),
            skus: skuArea.value,
          },
        });
        feedback.className = 'alert alert-success';
        feedback.textContent = `Lokasi ${res.locationCode}: ${res.summary}`;
        feedback.classList.remove('hidden');
        showToast(`${res.locationCode}: ${res.summary}`, 'success');
        skuArea.value = '';
        updatePreview();
      } catch (err) {
        feedback.className = 'alert alert-error';
        feedback.textContent = err.message;
        feedback.classList.remove('hidden');
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save';
      }
    });
  }

  /* ---- Data User (Admin & Master) ---- */
  function openUserFormModal(existingUser = null) {
    const isEdit = Boolean(existingUser);
    const isMasterRow = existingUser?.role === 'master';

    openModal({
      title: isEdit ? `Edit User: ${existingUser.username}` : 'Tambah User Baru',
      bodyHtml: `
        <div id="user-modal-error" class="alert alert-error hidden"></div>
        <form id="user-modal-form">
          <div class="field">
            <label for="um-username">User</label>
            <input id="um-username" type="text" class="input" value="${esc(
              existingUser ? existingUser.username : ''
            )}" ${isEdit ? 'disabled' : 'required'} placeholder="Username" autocapitalize="none" />
          </div>
          <div class="field">
            <label for="um-password">${
              isEdit ? 'Password Baru (kosongkan jika tidak diganti)' : 'Password (min. 8 karakter)'
            }</label>
            <div class="input-password-wrap">
              <input id="um-password" type="password" class="input" ${
                isEdit ? '' : 'required'
              } minlength="8" placeholder="Minimal 8 karakter" />
              <button type="button" id="um-eye-btn" class="eye-toggle-btn"></button>
            </div>
          </div>
          ${
            isMasterRow
              ? `<div class="field"><label>Jabatan</label><input type="text" class="input" value="Master (Dilindungi)" disabled /></div>`
              : `<div class="field">
                  <label for="um-role">Jabatan</label>
                  <select id="um-role" class="select">
                    <option value="staff" ${!existingUser || existingUser.role === 'staff' ? 'selected' : ''}>Staff</option>
                    <option value="admin" ${existingUser?.role === 'admin' ? 'selected' : ''}>Admin</option>
                  </select>
                </div>`
          }
        </form>
      `,
      footerButtons: [
        {
          label: 'Batal',
          className: 'btn btn-secondary btn-sm',
          onClick: closeModal,
        },
        {
          id: 'user-modal-submit-btn',
          label: isEdit ? 'Simpan Perubahan' : 'Tambah User',
          className: 'btn btn-primary btn-sm',
          onClick: async (btn) => {
            const errBox = document.getElementById('user-modal-error');
            errBox.classList.add('hidden');
            const username = document.getElementById('um-username').value.trim();
            const password = document.getElementById('um-password').value;
            const roleEl = document.getElementById('um-role');
            const role = roleEl ? roleEl.value : existingUser.role;

            if (!isEdit && password.length < 8) {
              errBox.textContent = 'Password minimal 8 karakter';
              errBox.classList.remove('hidden');
              return;
            }
            if (isEdit && password && password.length < 8) {
              errBox.textContent = 'Password baru minimal 8 karakter';
              errBox.classList.remove('hidden');
              return;
            }

            btn.disabled = true;
            try {
              if (isEdit) {
                await api(`/api/users/${existingUser.id}`, {
                  method: 'PUT',
                  body: {
                    password: password || undefined,
                    role: isMasterRow ? undefined : role,
                  },
                });
                showToast(`User ${existingUser.username} diperbarui`, 'success');
              } else {
                await api('/api/users', {
                  method: 'POST',
                  body: { username, password, role },
                });
                showToast(`User ${username} berhasil ditambahkan`, 'success');
              }
              closeModal();
              await loadUsers();
            } catch (err) {
              errBox.textContent = err.message;
              errBox.classList.remove('hidden');
              btn.disabled = false;
            }
          },
        },
      ],
      onReady: () => {
        bindPasswordToggle(
          document.getElementById('um-password'),
          document.getElementById('um-eye-btn')
        );
        const formEl = document.getElementById('user-modal-form');
        formEl?.addEventListener('submit', (e) => {
          e.preventDefault();
          document.getElementById('user-modal-submit-btn')?.click();
        });
        const focusTarget = isEdit
          ? document.getElementById('um-password')
          : document.getElementById('um-username');
        focusTarget?.focus();
      },
    });
  }

  function renderUserList() {
    const container = document.getElementById('users-list-container');
    if (!container) return;

    container.innerHTML = state.users
      .map((u) => {
        const isMaster = u.role === 'master';
        const isSelf = u.id === state.user.id;
        const canEdit = !isMaster || isSelf;
        const canDelete = !isMaster && !isSelf;

        return `
          <div class="list-card">
            <div class="list-card-top">
              <div>
                <div style="font-size:16px;font-weight:800;">${esc(u.username)} ${
                  isSelf ? '<span style="font-size:12px;color:var(--primary);">(Anda)</span>' : ''
                }</div>
                <div class="meta-line">Dibuat: ${esc(formatDateTime(u.createdAt))}</div>
              </div>
              <span class="badge ${roleBadgeClass(u.role)}">${roleLabel(u.role)}</span>
            </div>
            <div class="card-actions">
              ${
                canEdit
                  ? `<button type="button" class="btn btn-secondary btn-xs" data-edit-user="${u.id}">Edit</button>`
                  : `<span class="badge badge-slate">Akun Master Dilindungi</span>`
              }
              ${
                canDelete
                  ? `<button type="button" class="btn btn-soft-danger btn-xs" data-delete-user="${u.id}" data-username="${esc(
                      u.username
                    )}">Hapus</button>`
                  : ''
              }
            </div>
          </div>
        `;
      })
      .join('');

    container.querySelectorAll('[data-edit-user]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const u = state.users.find((x) => x.id === Number(btn.dataset.editUser));
        if (u) openUserFormModal(u);
      });
    });

    container.querySelectorAll('[data-delete-user]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const uid = Number(btn.dataset.deleteUser);
        const username = btn.dataset.username;
        const ok = await confirmDialog({
          title: 'Hapus User?',
          message: `Yakin ingin menghapus akun "${username}"?`,
          confirmLabel: 'Hapus User',
          confirmClass: 'btn-danger',
        });
        if (!ok) return;
        try {
          await api(`/api/users/${uid}`, { method: 'DELETE' });
          showToast(`User ${username} dihapus`, 'info');
          await loadUsers();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  async function loadUsers() {
    try {
      const data = await api('/api/users');
      state.users = data.users;
      renderUserList();
    } catch (err) {
      if (err.status !== 401) showToast(err.message, 'error');
    }
  }

  function renderUserManagementView() {
    els.main.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">Data User</h1>
          <p class="page-desc">Kelola akun Staff dan Admin (password minimal 8 karakter)</p>
        </div>
        <button type="button" id="add-user-btn" class="btn btn-primary btn-sm">+ Tambah User</button>
      </div>

      <div id="users-list-container" class="item-list">
        <div class="loading-state"><div class="spinner"></div><p>Memuat daftar user...</p></div>
      </div>
    `;

    document.getElementById('add-user-btn').addEventListener('click', () => openUserFormModal(null));
    loadUsers();
  }

  /* -------------------- App Render Orchestrator -------------------- */
  function renderApp() {
    if (!state.user) {
      renderLoginView();
      return;
    }

    document.body.classList.remove('logged-out');
    els.header.classList.remove('hidden');
    els.mobileNav.classList.remove('hidden');
    els.headerUserInfo.textContent = `${state.user.username} • ${roleLabel(state.user.role)}`;

    renderNav();

    switch (state.route) {
      case 'so':
        renderSoListView();
        break;
      case 'so-scan':
        renderSoScanView();
        break;
      case 'laporan':
        renderReportListView();
        break;
      case 'laporan-detail':
        renderReportDetailView();
        break;
      case 'input':
        renderMasterInputView();
        break;
      case 'users':
        renderUserManagementView();
        break;
      default:
        renderSoListView();
    }
  }

  /* -------------------- Global Listeners & Boot -------------------- */
  els.logoutBtn.addEventListener('click', async () => {
    await stopCamera();
    try {
      await api('/api/auth/logout', { method: 'POST', skipAuthRedirect: true });
    } catch {
      // ignore
    }
    state.user = null;
    state.activeSession = null;
    state.activeReport = null;
    showToast('Anda telah logout', 'info');
    renderApp();
  });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    els.installBtn.classList.remove('hidden');
  });

  els.installBtn.addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    els.installBtn.classList.add('hidden');
  });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }

  async function bootstrap() {
    try {
      const data = await api('/api/auth/me', { skipAuthRedirect: true });
      state.user = data.user;
    } catch {
      state.user = null;
    }
    renderApp();
  }

  bootstrap();
})();
