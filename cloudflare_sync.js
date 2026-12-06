// cloudflare_sync.js — Sistem Aktivasi via Cloudflare Workers + D1 (SECURED)
// Pengganti supabase_sync.js — API sama, backend beda
// V2 (2026-08-26): Session token admin, bukan token statis.
//   - adminLogin() mengembalikan token sesi (dari Worker) dan menyimpannya.
//   - Semua panggilan /admin/* menyertakan token via header X-Admin-Token.
//   - Tanpa token, Worker menolak dengan 401. Hanya admin login yang bisa menerbitkan kode.

(function () {
  'use strict';

  // Ganti URL ini setelah deploy Worker
  // 29-10-2026: backend pindah dari Cloudflare Worker ke VPS EduSmartDigital (edge function pkg-api).
  // Rollback: kembalikan ke 'https://pkg-backend.subariyantoss2.workers.dev'.
  var WORKER_URL = 'https://api.pokjawasjember.com/functions/v1/pkg-api';

  var ADMIN_TOKEN_KEY = 'pkg_admin_token';
  // 1 Nov 2026: token sesi AKUN (bukan admin) untuk sinkronisasi data penilaian.
  var ACCOUNT_TOKEN_KEY = 'pkg_account_token';

  // Flag: true kalau panggilan API terakhir ditolak 401 (sesi admin mati/kedaluwarsa)
  var lastAuthExpired = false;
  function wasAuthExpired() { return lastAuthExpired; }

  function hasConfig() {
    return !!WORKER_URL && WORKER_URL.indexOf('YOUR-SUBDOMAIN') === -1;
  }

  function getToken() {
    return localStorage.getItem(ADMIN_TOKEN_KEY) || '';
  }

  function headers() {
    var h = { 'Content-Type': 'application/json' };
    var t = getToken();
    if (t) h['X-Admin-Token'] = t;
    return h;
  }

  // Header untuk route data-* (pakai token AKUN, bukan token admin)
  function accHeaders() {
    var h = { 'Content-Type': 'application/json' };
    var t = getAccountToken();
    if (t) h['X-Account-Token'] = t;
    return h;
  }

  function getAccountToken() {
    try { return localStorage.getItem(ACCOUNT_TOKEN_KEY) || ''; } catch (e) { return ''; }
  }
  function setAccountToken(t) {
    try {
      if (t) localStorage.setItem(ACCOUNT_TOKEN_KEY, t);
      else localStorage.removeItem(ACCOUNT_TOKEN_KEY);
    } catch (e) {}
  }
  function hasAccountToken() { return !!getAccountToken(); }

  // Simpan token dari respons login/aktivasi akun
  function captureAccountToken(result) {
    if (result && result.ok && result.token) setAccountToken(result.token);
    return result;
  }

  // Panggilan data-* (POST)
  async function postData(path, params) {
    if (!hasConfig()) return { ok: false, message: 'Server belum dikonfigurasi' };
    if (!hasAccountToken()) return { ok: false, status: 'NO_SESSION', message: 'Belum login' };
    try {
      var r = await fetch(WORKER_URL + '/' + path, {
        method: 'POST', headers: accHeaders(), body: JSON.stringify(params || {})
      });
      if (r.status === 401) {
        setAccountToken('');
        return { ok: false, status: 'SESSION_EXPIRED', message: 'Sesi kedaluwarsa' };
      }
      var ct = r.headers.get('content-type') || '';
      if (ct.indexOf('application/json') >= 0) return await r.json();
      return { ok: false, message: await r.text() };
    } catch (e) {
      return { ok: false, offline: true, message: 'Gagal terhubung ke server.' };
    }
  }

  async function getData(path) {
    if (!hasConfig()) return { ok: false, message: 'Server belum dikonfigurasi' };
    if (!hasAccountToken()) return { ok: false, status: 'NO_SESSION', message: 'Belum login' };
    try {
      var r = await fetch(WORKER_URL + '/' + path, { method: 'GET', headers: accHeaders() });
      if (r.status === 401) {
        setAccountToken('');
        return { ok: false, status: 'SESSION_EXPIRED', message: 'Sesi kedaluwarsa' };
      }
      var ct = r.headers.get('content-type') || '';
      if (ct.indexOf('application/json') >= 0) return await r.json();
      return { ok: false, message: await r.text() };
    } catch (e) {
      return { ok: false, offline: true, message: 'Gagal terhubung ke server.' };
    }
  }

  async function postJson(path, params) {
    if (!hasConfig()) {
      return { ok: false, message: 'Cloudflare Worker belum dikonfigurasi' };
    }
    try {
      var r = await fetch(WORKER_URL + '/' + path, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify(params || {})
      });
      lastAuthExpired = (r.status === 401);
      var ct = r.headers.get('content-type') || '';
      if (ct.indexOf('application/json') >= 0) {
        return await r.json();
      }
      var text = await r.text();
      return text;
    } catch (e) {
      console.error('CloudflareSync error:', path, e);
      return { ok: false, message: 'Gagal terhubung ke server. Periksa koneksi internet.' };
    }
  }

  async function getJson(path) {
    if (!hasConfig()) {
      return { ok: false, message: 'Cloudflare Worker belum dikonfigurasi' };
    }
    try {
      var r = await fetch(WORKER_URL + '/' + path, {
        method: 'GET',
        headers: headers()
      });
      lastAuthExpired = (r.status === 401);
      var ct = r.headers.get('content-type') || '';
      if (ct.indexOf('application/json') >= 0) {
        return await r.json();
      }
      var text = await r.text();
      return text;
    } catch (e) {
      console.error('CloudflareSync error:', path, e);
      return { ok: false, message: 'Gagal terhubung ke server. Periksa koneksi internet.' };
    }
  }

  // --- ADMIN LOGIN ---
  // Mengembalikan { ok, username, nama, role, token }. Simpan token untuk panggilan berikutnya.
  async function adminLogin(username, password) {
    var result = await postJson('admin-login', { username: username, password: password });
    if (result && result.ok && result.token) {
      localStorage.setItem(ADMIN_TOKEN_KEY, result.token);
    }
    return result;
  }

  // --- ADMIN LOGOUT ---
  function adminLogout() {
    localStorage.removeItem(ADMIN_TOKEN_KEY);
  }

  // --- ADMIN CREATE CODE ---
  async function adminCreateCode(nama, madrasah, kabupaten, role, catatan, adminUsername, lock) {
    return postJson('admin/create-code', {
      nama: nama || null,
      madrasah: madrasah || null,
      kabupaten: kabupaten || null,
      role: role || null,
      catatan: catatan || null,
      lock: (lock === true || lock === false) ? lock : null
    });
  }

  // --- ADMIN CREATE CODES (BULK: 1 request -> N kode) ---
  // Dipakai untuk terbitkan banyak kode sekaligus. Loop create-code per-kode
  // kena rate limit nginx (auth_limit 3r/s burst 10) -> hanya ~22 dari 100
  // yang berhasil. Endpoint bulk menghindari itu.
  async function adminCreateCodes(jumlah, nama, madrasah, kabupaten, role, catatan, lock) {
    return postJson('admin/create-codes', {
      jumlah: jumlah,
      nama: nama || null,
      madrasah: madrasah || null,
      kabupaten: kabupaten || null,
      role: role || null,
      catatan: catatan || null,
      lock: (lock === true || lock === false) ? lock : null
    });
  }

  // --- ADMIN LIST CODES ---
  async function adminListCodes(adminUsername) {
    var result = await getJson('admin/list-codes');
    if (result && result.ok && Array.isArray(result.data)) {
      return result.data.map(function (row) {
        var status = 'unused';
        if (row.revoked) status = 'revoked';
        else if (row.activated) status = 'activated';
        return {
          id: String(row.id),
          code: row.code,
          code_full: row.code,
          code_hint: row.code,
          nama_pengguna: row.nama || '',
          nama: row.nama || '',
          madrasah: row.madrasah || '',
          kabupaten: row.kabupaten || '',
          role: row.role || '',
          catatan: row.catatan || '',
          locked: !!row.locked,
          status: status,
          device_id: row.device_id || '',
          created_at: row.created_at || '',
          created_by: row.created_by || ''
        };
      });
    }
    if (Array.isArray(result)) return result;
    return [];
  }

  // --- ADMIN REVOKE CODE ---
  async function adminRevokeCode(codeId, adminUsername) {
    var result = await postJson('admin/revoke-code', { id: codeId });
    if (result && result.ok) return 'REVOKED';
    if (result && result.message) return result.message;
    return 'FAILED';
  }

  // --- ADMIN EDIT CODE ---
  async function adminEditCode(codeId, adminUsername, nama, madrasah, kabupaten, role, catatan, lock) {
    return postJson('admin/edit-code', {
      id: codeId,
      nama: nama || null,
      madrasah: madrasah || null,
      kabupaten: kabupaten || null,
      role: role || null,
      catatan: catatan || null,
      lock: (lock === true || lock === false) ? lock : null
    });
  }

  // --- ADMIN DELETE CODE ---
  async function adminDeleteCode(codeId, adminUsername) {
    var result = await postJson('admin/delete-code', { id: codeId });
    if (result && result.ok) return 'DELETED';
    if (result && result.message) return result.message;
    return 'FAILED';
  }

  // --- ADMIN DELETE ALL CODES ---
  async function adminDeleteAllCodes(adminUsername) {
    return postJson('admin/delete-all-codes', {});
  }

  // --- ADMIN STATS ---
  async function adminStats(adminUsername) {
    return getJson('admin/stats');
  }

  // --- ACTIVATE ACCOUNT (user side) — 1 kode aktivasi = 1 AKUN ---
  // Identitas (nama/madrasah/kabupaten/role) diutamakan dari kode (server);
  // parameter di sini hanya fallback bila kode tidak memuatnya.
  // Mengembalikan objek: { ok, status, account, message }
  async function activateAccount(code, username, password, deviceId, deviceInfo, nama, madrasah, kabupaten, role) {
    return captureAccountToken(await postJson('activate-account', {
      code: code,
      username: username,
      password: password,
      device_id: deviceId,
      user_agent: deviceInfo || '',
      nama: nama || null,
      madrasah: madrasah || null,
      kabupaten: kabupaten || null,
      role: role || null
    }));
  }

  // --- LOGIN ACCOUNT (user side) — wajib online, akun bisa dari perangkat mana pun ---
  // Mengembalikan objek: { ok, status, account, message }
  async function loginAccount(username, password, deviceId, deviceInfo) {
    return captureAccountToken(await postJson('login-account', {
      username: username,
      password: password,
      device_id: deviceId,
      user_agent: deviceInfo || ''
    }));
  }

  // --- ADMIN: AKUN ---
  async function adminListAccounts() { return getJson('admin/list-accounts'); }
  async function adminResetPassword(username, newPassword) {
    return postJson('admin/reset-password', { username: username, new_password: newPassword });
  }
  async function adminEditAccount(username, nama, madrasah, kabupaten, role, newUsername) {
    return postJson('admin/edit-account', { username: username, new_username: newUsername || username, nama: nama || null, madrasah: madrasah || null, kabupaten: kabupaten || null, role: role || null });
  }
  async function adminRevokeAccount(username) { return postJson('admin/revoke-account', { username: username }); }
  async function adminUnrevokeAccount(username) { return postJson('admin/unrevoke-account', { username: username }); }
  async function adminDeleteAccount(username) { return postJson('admin/delete-account', { username: username }); }
  async function adminAccountDevices(username) {
    return getJson('admin/account-devices?username=' + encodeURIComponent(username));
  }

  // --- CLAIM ACCOUNT (migrasi akun lama 1-kode-1-perangkat → 1-kode-1-akun) ---
  // Hanya berhasil jika dijalankan di PERANGKAT yang dulu mengaktivasi kode tsb.
  async function claimAccount(code, username, password, deviceId, deviceInfo, nama, madrasah, kabupaten, role) {
    return captureAccountToken(await postJson('claim-account', {
      code: code,
      username: username,
      password: password,
      device_id: deviceId,
      user_agent: deviceInfo || '',
      nama: nama || null,
      madrasah: madrasah || null,
      kabupaten: kabupaten || null,
      role: role || null
    }));
  }

  // --- DATA PENILAIAN (sinkronisasi per akun, butuh token sesi akun) ---
  // scope = nama bagian data: guru, kamad, penilaian, skor, kehadiran, pkb, dst.
  async function dataSet(scope, payload, periode, deviceId) {
    return postData('data-set', {
      scope: scope, payload: payload,
      periode: periode || 0, device_id: deviceId || ''
    });
  }
  async function dataGet(scope) {
    return getData('data-get' + (scope ? '?scope=' + encodeURIComponent(scope) : ''));
  }
  async function dataList() { return getData('data-list'); }
  async function dataDel(scope, periode) {
    return postData('data-del', { scope: scope, periode: periode || 0 });
  }
  function logoutAccount() { setAccountToken(''); }

  // --- FORGOT PASSWORD (self-service) ---
  // Verifikasi memakai kode aktivasi akun (1 kode = 1 akun).
  async function resetPasswordByCode(username, code, newPassword) {
    return postJson('reset-password-code', {
      username: username,
      code: code,
      new_password: newPassword
    });
  }

  // --- CODE DETAILS (auto-isi & kunci identitas saat aktivasi) ---
  async function codeDetails(code) {
    return getJson('code-details?code=' + encodeURIComponent(code));
  }

  // --- ACTIVATE CODE (lama, dipertahankan untuk kompatibilitas) ---
  async function activateCode(code, deviceId, nama, username, madrasah, kabupaten, role, deviceInfo) {
    var result = await postJson('activate-code', {
      code: code,
      device_id: deviceId
    });
    if (typeof result === 'string') return result;
    if (result && typeof result === 'object') {
      if (result.ok) return 'ACTIVATED';
      if (result.message) return result.message;
    }
    return 'UNKNOWN';
  }

  // --- CHECK CODE STATUS (without activating) ---
  async function checkCodeStatus(code) {
    var result = await getJson('check-code?code=' + encodeURIComponent(code));
    if (result && result.ok) return result.status;
    if (typeof result === 'string') return result;
    if (result && result.message) return result.message;
    return 'INVALID_CODE';
  }

  // --- EXPORT: expose (same API as SupabaseSync) ---
  window.SupabaseSync = {
    hasConfig: hasConfig,
    wasAuthExpired: wasAuthExpired,
    adminLogin: adminLogin,
    adminLogout: adminLogout,
    adminCreateCode: adminCreateCode,
    adminCreateCodes: adminCreateCodes,
    adminListCodes: adminListCodes,
    adminRevokeCode: adminRevokeCode,
    adminEditCode: adminEditCode,
    adminDeleteCode: adminDeleteCode,
    adminDeleteAllCodes: adminDeleteAllCodes,
    adminStats: adminStats,
    // Akun (1 kode = 1 akun)
    activateAccount: activateAccount,
    claimAccount: claimAccount,
    loginAccount: loginAccount,
    resetPasswordByCode: resetPasswordByCode,
    adminListAccounts: adminListAccounts,
    adminResetPassword: adminResetPassword,
    adminEditAccount: adminEditAccount,
    adminRevokeAccount: adminRevokeAccount,
    adminUnrevokeAccount: adminUnrevokeAccount,
    adminDeleteAccount: adminDeleteAccount,
    adminAccountDevices: adminAccountDevices,
    // Lega­cy
    activateCode: activateCode,
    checkCodeStatus: checkCodeStatus,
    codeDetails: codeDetails,
    // Data penilaian (per akun)
    dataSet: dataSet,
    dataGet: dataGet,
    dataList: dataList,
    dataDel: dataDel,
    hasAccountToken: hasAccountToken,
    getAccountToken: getAccountToken,
    setAccountToken: setAccountToken,
    logoutAccount: logoutAccount
  };
})();
