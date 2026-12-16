// auth.js - Sistem Aktivasi Supabase + Login + PIN Lock untuk PKG App SPA
// V5 Supabase (2026-08-20): Kode aktivasi di server (Supabase), data PKG di localStorage.
// Admin login via Supabase RPC (tabel pkg_admins).
// User login: 100% localStorage (username + password_hash FNV1a).
// 1 kode = 1 perangkat (device ID binding via localStorage).

(function () {
  'use strict';

  // --- CONSTANTS ---
  var KEY_PIN_HASH = 'pkg_v1_pin_hash';
  var KEY_PIN_SALT = 'pkg_v1_pin_salt';
  var KEY_UNLOCKED = 'pkg_v1_unlocked';

  // Activation & Account Keys
  var KEY_ACTIVATED = 'pkg_v1_activated';
  var KEY_ACTIVATION_CODE = 'pkg_v1_activation_code';
  var KEY_DEVICE_ID = 'pkg_device_id';

  var KEY_USER_ROLE = 'pkg_v1_user_role';
  var KEY_USER_USERNAME = 'pkg_v1_user_username';
  var KEY_USER_PASSWORD_HASH = 'pkg_v1_user_password_hash';
  var KEY_USER_FULLNAME = 'pkg_v1_user_fullname';
  var KEY_USER_MADRASAH = 'pkg_v1_user_madrasah';
  var KEY_USER_KABUPATEN = 'pkg_v1_user_kabupaten';
  // '1' = identitas (nama madrasah & nama kepala madrasah) dikunci oleh Admin
  // melalui kode aktivasi. Dipakai untuk mengunci kolom identitas di UI.
  var KEY_IDENTITY_LOCKED = 'pkg_v1_identity_locked';

  var KEY_LOGGED_IN = 'pkg_v1_logged_in';
  var KEY_ACCOUNT_VERIFIED = 'pkg_v1_account_verified_at'; // kapan terakhir verifikasi akun ke server

  // Trial keys & config
  var KEY_TRIAL_START = 'pkg_v1_trial_start';
  var KEY_TRIAL_MODE = 'pkg_v1_trial_mode';
  var TRIAL_DAYS = 3; // sesuai permintaan Pak Yanto: 3 hari

  // Admin session keys
  var KEY_ADMIN_LOGGED_IN = 'pkg_admin_session';
  var KEY_ADMIN_USERNAME = 'pkg_admin_username';
  var KEY_ADMIN_NAMA = 'pkg_admin_nama';
  var KEY_LOCAL_ADMIN_HASH = 'pkg_v1_local_admin_hash';
  var KEY_LOCAL_ADMIN_USER = 'pkg_v1_local_admin_user';

  // Admin login sekarang hanya lewat server (Cloudflare Worker) dengan session token.
  // TIDAK ada credential default hardcoded di client. Ini mencegah bocornya password admin ke repo public.

  // --- CRYPTO UTILS ---
  // SHA-256 via Web Crypto API (async, returns hex string)
  async function sha256(str) {
    var buf = new TextEncoder().encode(str);
    var hash = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(hash)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  function fnv1aHash(str) {
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    var h2 = 0x811c9dc5;
    var s2 = (h >>> 0).toString(16).padStart(8, '0') + str;
    for (var j = 0; j < s2.length; j++) {
      h2 ^= s2.charCodeAt(j);
      h2 = Math.imul(h2, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  }

  async function sha256(text) {
    if (window.crypto && window.crypto.subtle) {
      var buf = new TextEncoder().encode(text);
      var hash = await crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(hash))
        .map(function (b) { return b.toString(16).padStart(2, '0'); })
        .join('');
    }
    return fnv1aHash(text);
  }

  function randomSalt() {
    if (window.crypto && window.crypto.getRandomValues) {
      var arr = new Uint8Array(16);
      crypto.getRandomValues(arr);
      return Array.from(arr).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
    }
    var s = '';
    for (var i = 0; i < 32; i++) s += Math.floor(Math.random() * 16).toString(16);
    return s;
  }

  // --- DEVICE ID (simple browser-generated) ---
  function getDeviceId() {
    var id = localStorage.getItem(KEY_DEVICE_ID);
    if (!id) {
      id = 'DEV-' + Date.now().toString(36).toUpperCase() + '-' + Math.random().toString(36).substr(2, 8).toUpperCase();
      localStorage.setItem(KEY_DEVICE_ID, id);
    }
    return id;
  }

  // --- PIN LOCK LOGIC ---
  async function setPin(pin) {
    if (!/^\d{4,6}$/.test(pin)) throw new Error('PIN harus 4-6 digit angka');
    var salt = randomSalt();
    var hash = await sha256(salt + ':' + pin);
    localStorage.setItem(KEY_PIN_SALT, salt);
    localStorage.setItem(KEY_PIN_HASH, hash);
    sessionStorage.setItem(KEY_UNLOCKED, '1');
  }

  async function verifyPin(pin) {
    var salt = localStorage.getItem(KEY_PIN_SALT);
    var stored = localStorage.getItem(KEY_PIN_HASH);
    if (!salt || !stored) return false;
    var hash = await sha256(salt + ':' + pin);
    return hash === stored;
  }

  function isPinSet() {
    return !!(localStorage.getItem(KEY_PIN_HASH) && localStorage.getItem(KEY_PIN_SALT));
  }

  function clearPin() {
    localStorage.removeItem(KEY_PIN_HASH);
    localStorage.removeItem(KEY_PIN_SALT);
    sessionStorage.removeItem(KEY_UNLOCKED);
  }

  function isUnlocked() {
    if (!isPinSet()) return true;
    return sessionStorage.getItem(KEY_UNLOCKED) === '1';
  }

  function unlock() { sessionStorage.setItem(KEY_UNLOCKED, '1'); }
  function lock() { sessionStorage.removeItem(KEY_UNLOCKED); }

  function escapeHtml(s) {
    if (s === null || s === undefined) return '';
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // --- AUTH STATUS CHECKS ---
  function isActivated() {
    return localStorage.getItem(KEY_ACTIVATED) === 'true';
  }

  function isLoggedIn() {
    return localStorage.getItem(KEY_LOGGED_IN) === 'true';
  }

  function isAdminLoggedIn() {
    return localStorage.getItem(KEY_ADMIN_LOGGED_IN) === 'true';
  }

  function getAdminInfo() {
    return {
      username: localStorage.getItem(KEY_ADMIN_USERNAME) || '',
      nama: localStorage.getItem(KEY_ADMIN_NAMA) || ''
    };
  }

  function getUserInfo() {
    return {
      role: localStorage.getItem(KEY_USER_ROLE) || 'kamad',
      username: localStorage.getItem(KEY_USER_USERNAME) || '',
      fullname: localStorage.getItem(KEY_USER_FULLNAME) || '',
      madrasah: localStorage.getItem(KEY_USER_MADRASAH) || '',
      kabupaten: localStorage.getItem(KEY_USER_KABUPATEN) || '',
      deviceId: getDeviceId(),
      // true = nama madrasah & nama kepala madrasah dikunci Admin lewat kode aktivasi.
      identityLocked: localStorage.getItem(KEY_IDENTITY_LOCKED) === '1'
    };
  }

  // --- TRIAL ENGINE ---
  // Mode trial aktif jika role = 'trial' atau penanda trial_mode = '1'.
  function isTrial() {
    var role = (localStorage.getItem(KEY_USER_ROLE) || '').toLowerCase();
    var trialFlag = localStorage.getItem(KEY_TRIAL_MODE) === '1';
    return trialFlag || role === 'trial';
  }

  function getTrialStartMs() {
    var s = localStorage.getItem(KEY_TRIAL_START);
    if (!s) {
      var now = Date.now();
      localStorage.setItem(KEY_TRIAL_START, String(now));
      return now;
    }
    return parseInt(s, 10) || Date.now();
  }

  function getTrialDaysLeft() {
    if (!isTrial()) return -1;
    var startMs = getTrialStartMs();
    var endMs = startMs + TRIAL_DAYS * 24 * 3600 * 1000;
    var diffMs = endMs - Date.now();
    if (diffMs <= 0) return 0;
    return Math.max(1, Math.ceil(diffMs / (24 * 3600 * 1000)));
  }

  function isTrialExpired() {
    if (!isTrial()) return false;
    var startMs = getTrialStartMs();
    var endMs = startMs + TRIAL_DAYS * 24 * 3600 * 1000;
    return Date.now() >= endMs;
  }

  // Mulai trial: set role = 'trial' + tandai mode & tanggal mulai.
  // opts (opsional): { username, fullname, madrasah, kabupaten, password }
  function startTrial(opts) {
    opts = opts || {};
    localStorage.setItem(KEY_TRIAL_MODE, '1');
    localStorage.setItem(KEY_TRIAL_START, String(Date.now()));
    localStorage.setItem(KEY_USER_ROLE, 'trial');
    // Trial dianggap teraktivasi agar lolos gate aktivasi (role 'trial' yg menentukan perilaku).
    localStorage.setItem(KEY_ACTIVATED, 'true');
    // Gunakan data dari form kalau ada, kalau tidak fallback ke akun demo.
    var uname = (opts.username || '').trim().toLowerCase();
    var pass = (opts.password || '').trim();
    if (uname) localStorage.setItem(KEY_USER_USERNAME, uname);
    if (opts.fullname) localStorage.setItem(KEY_USER_FULLNAME, opts.fullname);
    if (opts.madrasah) localStorage.setItem(KEY_USER_MADRASAH, opts.madrasah);
    if (opts.kabupaten) localStorage.setItem(KEY_USER_KABUPATEN, opts.kabupaten);
    if (pass) localStorage.setItem(KEY_USER_PASSWORD_HASH, fnv1aHash(pass));
    // Kalau masih kosong (belum ada akun), beri default demo.
    if (!localStorage.getItem(KEY_USER_USERNAME)) {
      localStorage.setItem(KEY_USER_USERNAME, 'trial');
      localStorage.setItem(KEY_USER_FULLNAME, 'Pengguna Trial');
      localStorage.setItem(KEY_USER_PASSWORD_HASH, fnv1aHash('trial123'));
    }
    return true;
  }

  // --- VIEWS & RENDER OVERLAYS ---

  // 1. Screen Aktivasi & Registrasi (kode divalidasi via Supabase)
  function renderActivationScreen() {
    var overlay = document.getElementById('pkg-auth-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'pkg-auth-overlay';
      document.body.appendChild(overlay);
    }

    overlay.innerHTML = '\
      <style>\
        #pkg-auth-overlay {\
          position: fixed; inset: 0; z-index: 3000;\
          background: linear-gradient(135deg, #1e40af 0%, #14304f 100%);\
          display: flex; align-items: flex-start; justify-content: center; overflow-y: auto;\
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;\
          padding: 1rem;\
        }\
        .auth-card {\
          background: #fff; border-radius: 12px; padding: 2rem;\
          width: 100%; max-width: 480px;\
          box-shadow: 0 12px 40px rgba(0,0,0,.25);\
        }\
        .auth-logo { text-align: center; margin-bottom: 1.5rem; }\
        .auth-logo i { font-size: 3rem; color: #14304f; }\
        .auth-logo h2 { margin: 0.5rem 0 0; color: #14304f; font-size: 1.5rem; font-weight: bold; }\
        .auth-logo p { margin: 0; color: #666; font-size: 0.85rem; }\
        .form-group { margin-bottom: 1rem; }\
        .form-group label { display: block; font-size: 0.85rem; font-weight: 600; margin-bottom: 0.25rem; color: #333; }\
        .form-group input, .form-group select {\
          width: 100%; padding: 0.6rem; border: 2px solid #ddd; border-radius: 8px; outline: none; font-size: 0.95rem;\
        }\
        .form-group input:focus, .form-group select:focus { border-color: #14304f; }\
        .pw-wrap { position: relative; }\
        .pw-wrap input { padding-right: 2.6rem; }\
        .pw-toggle {\
          position: absolute; top: 0; right: 0; height: 100%; width: 2.6rem;\
          display: flex; align-items: center; justify-content: center;\
          background: transparent; border: 0; padding: 0; cursor: pointer;\
          color: #666; font-size: 1.1rem; line-height: 1;\
        }\
        .pw-toggle:hover { color: #14304f; }\
        .pw-toggle:focus { outline: none; color: #14304f; }\
        .btn-auth-submit {\
          width: 100%; background: #14304f; color: white; border: 0;\
          padding: 0.75rem; border-radius: 8px; font-weight: 600; cursor: pointer;\
          font-size: 1rem; margin-top: 1rem; transition: background 0.2s;\
        }\
        .btn-auth-submit:hover { background: #0e2338; }\
        .btn-auth-submit:disabled { background: #999; cursor: not-allowed; }\
        .auth-err { color: #c0392b; font-size: 0.85rem; min-height: 1.2rem; margin-bottom: 0.5rem; text-align: center; }\
        .auth-info { color: #1e40af; font-size: 0.85rem; min-height: 1.2rem; margin-bottom: 0.5rem; text-align: center; }\
        .device-info-text { font-size: 0.75rem; color: #888; text-align: center; margin-top: 1rem; }\
      </style>\
      <div class="auth-card">\
        <div class="auth-logo">\
          <i class="bi bi-shield-check"></i>\
          <h2>Aktivasi & Registrasi Akun</h2>\
          <p>PKG Pokjawas Madrasah (KMA 1503)</p>\
        </div>\
        <div class="auth-err" id="auth-reg-err"></div>\
        <div class="auth-info" id="auth-reg-info"></div>\
        \
        <div class="form-group">\
          <label>Kode Aktivasi (PKG-XXXX-XXXX)</label>\
          <input id="reg-code" type="text" placeholder="Masukkan kode dari Admin/Ketua Pokjawas" autocomplete="off" style="text-transform: uppercase;">\
          <div id="reg-code-info" style="font-size:.8rem; margin-top:.35rem; line-height:1.35;"></div>\
        </div>\
        \
        <div class="form-group">\
          <label>Pilihan Peran (Role)</label>\
          <select id="reg-role">\
            <option value="pengawas">Pengawas - Pembina</option>\
            <option value="kamad">Kepala Madrasah (Kamad) - Penilai</option>\
            <option value="trial">Trial (3 Hari)</option>\
          </select>\
        </div>\
        \
        <div class="form-group">\
          <label>Nama Pengguna (Username untuk login)</label>\
          <input id="reg-username" type="text" placeholder="Contoh: kamad_sukowono" autocomplete="off" maxlength="60">\
          <div id="reg-username-err" style="display:none; color:#c0392b; font-size:.8rem; margin-top:.3rem; line-height:1.35;"></div>\
        </div>\
        \
        <div class="form-group">\
          <label id="reg-fullname-label">Nama Kepala Madrasah / Pengguna</label>\
          <input id="reg-fullname" type="text" placeholder="Nama Lengkap beserta gelar" autocomplete="off">\
        </div>\
        \
        <div class="form-group">\
          <label id="reg-madrasah-label">Nama Madrasah</label>\
          <input id="reg-madrasah" type="text" placeholder="Contoh: MTs Negeri 1 Jember" autocomplete="organization">\
        </div>\
        \
        <div class="form-group">\
          <label id="reg-kabupaten-label">Kabupaten/Kota Asal</label>\
          <input id="reg-kabupaten" type="text" placeholder="Contoh: Kabupaten Jember" autocomplete="address-level2">\
        </div>\
        <div id="reg-lock-note" style="display:none; background:#eaf5ea; border:1px solid #b7dcb7; color:#1e5c1e; border-radius:8px; padding:.55rem .7rem; font-size:.8rem; line-height:1.4; margin-bottom:1rem;">\
          <i class="bi bi-lock-fill"></i> <b>Identitas dikunci.</b> Nama madrasah dan nama kepala madrasah ditetapkan oleh Admin untuk kode ini dan tidak dapat diubah.\
        </div>\
        \
        <div class="form-group">\
          <label>Password</label>\
          <div class="pw-wrap">\
            <input id="reg-password" type="password" placeholder="Minimal 6 karakter" autocomplete="off">\
            <button type="button" class="pw-toggle" data-target="reg-password" aria-label="Lihat password" title="Lihat password"><i class="bi bi-eye"></i></button>\
          </div>\
        </div>\
        \
        <div class="form-group">\
          <label>Konfirmasi Password</label>\
          <div class="pw-wrap">\
            <input id="reg-confirm" type="password" placeholder="Ulangi password" autocomplete="off">\
            <button type="button" class="pw-toggle" data-target="reg-confirm" aria-label="Lihat password" title="Lihat password"><i class="bi bi-eye"></i></button>\
          </div>\
        </div>\
        \
        <button class="btn-auth-submit" id="btn-reg-submit">Aktifkan & Daftar Akun</button>\
        <div style="text-align:center; margin-top:.75rem; font-size:.85rem;">\
          <a id="link-to-trial" style="color:#c0392b; cursor:pointer; text-decoration:none; font-weight:600;">Belum punya kode? Coba versi Trial 3 hari</a>\
        </div>\
        \
        <div class="device-info-text">\
          Device ID: ' + getDeviceId() + '<br>\
          Satu Kode Aktivasi hanya berlaku untuk SATU AKUN. Setelah aktif, akun bisa login dari perangkat mana pun.\
        </div>\
        \
        <div style="text-align:center; margin-top:1rem; font-size:.85rem;">\
          <a id="link-to-login" style="color:#14304f; cursor:pointer; text-decoration:none; font-weight:600;">Sudah Memiliki Akun? Login di sini</a>\
        </div>\
        <div style="text-align:center; margin-top:1.25rem; padding-top:1rem; border-top:1px dashed #ddd;">\
          <div id="trial-expired-msg" style="display:none; color:#c0392b; font-size:.85rem; margin-bottom:.75rem; font-weight:600;">\
            <i class="bi bi-exclamation-triangle"></i> Masa Trial (3 hari) sudah berakhir. Silakan aktivasi dengan kode resmi.\
          </div>\
          <button id="btn-start-trial" type="button" style="width:100%; background:#6c757d; color:white; border:0; padding:.65rem; border-radius:8px; font-weight:600; cursor:pointer; font-size:.95rem;">\
            <i class="bi bi-clock-history"></i> Coba Trial (3 Hari)\
          </button>\
          <div style="font-size:.75rem; color:#888; margin-top:.5rem;">Akses penuh 3 hari. Dokumen cetak berwatermark "TRIAL".</div>\
        </div>\
      </div>';

    // Toggle lihat/sembunyikan password (ikon mata)
    overlay.querySelectorAll('.pw-toggle').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var inp = document.getElementById(btn.getAttribute('data-target'));
        if (!inp) return;
        var show = inp.type === 'password';
        inp.type = show ? 'text' : 'password';
        var ic = btn.querySelector('i');
        if (ic) ic.className = show ? 'bi bi-eye-slash' : 'bi bi-eye';
        var lbl = show ? 'Sembunyikan password' : 'Lihat password';
        btn.setAttribute('aria-label', lbl);
        btn.setAttribute('title', lbl);
      });
    });

    var roleSel = document.getElementById('reg-role');
    if (roleSel) {
      roleSel.addEventListener('change', function () { roleSel.dataset.touched = '1'; });
    }
    var linkLogin = document.getElementById('link-to-login');
    if (linkLogin) {
      linkLogin.addEventListener('click', function () {
        var oldOverlay = document.getElementById('pkg-auth-overlay');
        if (oldOverlay) oldOverlay.remove();
        renderLoginScreen();
      });
    }

    var linkTrial = document.getElementById('link-to-trial');
    if (linkTrial) {
      linkTrial.addEventListener('click', function () {
        if (confirm('Ya, saya ingin mencoba versi Trial 3 hari?\n\nSelama masa trial:\n- Semua dokumen cetak/PDF/DOCX diberi watermark "TRIAL"\n- Berfungsi penuh selama 3 hari\n- Setelah habis, hubungi Admin untuk kode aktivasi penuh')) {
          startTrial();
          alert('Mode Trial 3 hari diaktifkan!\n\nUsername: trial\nPassword: trial123\n\nSemua dokumen cetak akan diberi watermark TRIAL selama masa trial.');
          location.hash = '#/';
          location.reload();
        }
      });
    }

    var btnTrial = document.getElementById('btn-start-trial');
    if (btnTrial) {
      btnTrial.addEventListener('click', function () {
        if (confirm('Mulai mode Trial? Akses penuh 3 hari, dokumen cetak ada watermark TRIAL. Setelah 3 hari harus aktivasi dengan kode resmi. Lanjutkan?')) {
          startTrial();
        }
      });
    }

    if (sessionStorage.getItem('pkg_trial_just_expired') === '1') {
      sessionStorage.removeItem('pkg_trial_just_expired');
      var _trialMsg = document.getElementById('trial-expired-msg');
      if (_trialMsg) _trialMsg.style.display = 'block';
    }

    var groupMadrasah = document.getElementById('group-madrasah');
    if (roleSel && groupMadrasah) {
      roleSel.addEventListener('change', function () {
        groupMadrasah.style.display = roleSel.value === 'pengawas' ? 'none' : 'block';
      });
    }

    // --- Auto-isi identitas dari kode aktivasi (dikunci; tidak bisa diedit user) ---
    var codeInput = document.getElementById('reg-code');
    var codeInfoEl = document.getElementById('reg-code-info');
    var madrasahInput = document.getElementById('reg-madrasah');
    var kabupatenInput = document.getElementById('reg-kabupaten');
    var fullnameInput = document.getElementById('reg-fullname');
    var lockNote = document.getElementById('reg-lock-note');
    var lastCheckedCode = '';
    // Flag identitas terkunci (dari server). Kosong = tidak dikunci.
    var lock = { aktif: false, nama: false, madrasah: false, kabupaten: false };

    // Kunci/buka satu kolom identitas supaya tidak bisa diubah pengguna.
    function setLocked(el, locked) {
      if (!el) return;
      if (locked) {
        if (!el.dataset.lockedStyle) el.dataset.lockedStyle = el.style.cssText || '';
        el.readOnly = true;
        el.style.background = '#f2f2f2';
        el.style.cursor = 'not-allowed';
        el.title = 'Ditetapkan Admin — tidak dapat diubah';
      } else {
        el.readOnly = false;
        el.style.background = '';
        el.style.cursor = '';
        el.title = '';
      }
    }

    function resetLocks() {
      lock = { aktif: false, nama: false, madrasah: false, kabupaten: false };
      setLocked(fullnameInput, false);
      setLocked(madrasahInput, false);
      setLocked(kabupatenInput, false);
      if (lockNote) {
        lockNote.style.display = 'none';
        lockNote.style.background = '#eaf5ea';
        lockNote.style.borderColor = '#b7dcb7';
        lockNote.style.color = '#1e5c1e';
      }
    }

    function clearCodeInfo() {
      if (codeInfoEl) { codeInfoEl.textContent = ''; codeInfoEl.style.color = ''; }
      if (madrasahInput) { madrasahInput.value = ''; }
      if (kabupatenInput) { kabupatenInput.value = ''; }
      if (fullnameInput) { fullnameInput.value = ''; }
      resetLocks();
      lastCheckedCode = '';
    }

    async function checkCodeAndFill() {
      if (!codeInput) return;
      var code = codeInput.value.trim().toUpperCase();
      if (code === lastCheckedCode) return;
      if (!validateCodeFormat(code)) {
        if (code) {
          if (codeInfoEl) { codeInfoEl.style.color = '#c0392b'; codeInfoEl.textContent = 'Format kode belum benar (PKG-XXXX-XXXX).'; }
        } else {
          clearCodeInfo();
        }
        return;
      }
      lastCheckedCode = code;
      if (codeInfoEl) { codeInfoEl.style.color = '#1e40af'; codeInfoEl.textContent = 'Memeriksa kode aktivasi...'; }
      if (!window.SupabaseSync || !window.SupabaseSync.codeDetails) {
        if (codeInfoEl) { codeInfoEl.style.color = '#888'; codeInfoEl.textContent = 'Kode akan diverifikasi saat aktivasi.'; }
        return;
      }
      var res = await window.SupabaseSync.codeDetails(code);
      if (res && res.ok) {
        // Identitas TERKUNCI: nilai dari kode (server) menggantikan input pengguna,
        // kolom dijadikan readonly. Selama tidak dikunci, data kode hanya prefill.
        var dikunci = !!res.locked;
        resetLocks();
        if (dikunci) {
          lock = {
            aktif: true,
            nama: !!res.lock_nama,
            madrasah: !!res.lock_madrasah,
            kabupaten: !!res.lock_kabupaten
          };
          if (lock.nama && res.nama && fullnameInput) fullnameInput.value = res.nama;
          if (lock.madrasah && res.madrasah && madrasahInput) madrasahInput.value = res.madrasah;
          if (lock.kabupaten && res.kabupaten && kabupatenInput) kabupatenInput.value = res.kabupaten;
          setLocked(fullnameInput, lock.nama);
          setLocked(madrasahInput, lock.madrasah);
          setLocked(kabupatenInput, lock.kabupaten);
          if (lockNote) {
            var kunciTxt = [];
            if (lock.madrasah && res.madrasah) kunciTxt.push('madrasah <b>' + escapeHtml(res.madrasah) + '</b>');
            if (lock.nama && res.nama) kunciTxt.push('nama <b>' + escapeHtml(res.nama) + '</b>');
            lockNote.innerHTML = '<i class="bi bi-lock-fill"></i> <b>Identitas dikunci.</b> ' +
              (kunciTxt.length ? 'Kode ini terikat pada ' + kunciTxt.join(' dan ') + '. ' : '') +
              'Nilai tersebut ditetapkan Admin dan tidak dapat diubah.';
            lockNote.style.display = 'block';
          }
        } else {
          // Kode TERKUNCI tapi madrasah belum diisi Admin -> nilai yang diketik
          // pengguna akan DIBEKUKAN permanen saat aktivasi (lock-on-first-use).
          if (res.freeze_pending) {
            lock = { aktif: true, nama: false, madrasah: true, kabupaten: false };
            setLocked(fullnameInput, false);
            setLocked(madrasahInput, false);  // masih boleh diketik, tapi sekali saja
            setLocked(kabupatenInput, false);
            if (res.nama && fullnameInput && !fullnameInput.value.trim()) fullnameInput.value = res.nama;
            if (lockNote) {
              lockNote.innerHTML = '<i class="bi bi-lock-fill"></i> <b>Identitas akan dikunci.</b> ' +
                'Nama madrasah yang Anda isi di bawah akan <b>dipakai permanen</b> dan tidak dapat diubah setelah aktivasi. Periksa ejaannya sebelum melanjutkan.';
              lockNote.style.background = '#fff8e1';
              lockNote.style.borderColor = '#ffe082';
              lockNote.style.color = '#7a5b00';
              lockNote.style.display = 'block';
            }
            if (madrasahInput) madrasahInput.title = 'Akan dikunci permanen setelah aktivasi';
          }
          if (res.madrasah) {
            if (madrasahInput) madrasahInput.placeholder = res.madrasah;
            if (madrasahInput && !madrasahInput.value.trim()) madrasahInput.value = res.madrasah;
          }
          if (res.kabupaten) {
            if (kabupatenInput) kabupatenInput.placeholder = res.kabupaten;
            if (kabupatenInput && !kabupatenInput.value.trim()) kabupatenInput.value = res.kabupaten;
          }
          if (res.nama && fullnameInput && !fullnameInput.value.trim()) fullnameInput.value = res.nama;
        }
        if (res.role && roleSel) {
          var hasRole = false;
          for (var i = 0; i < roleSel.options.length; i++) {
            if (roleSel.options[i].value === res.role) { hasRole = true; break; }
          }
          if (hasRole) {
            if (!roleSel.dataset.touched) roleSel.value = res.role;
            if (typeof roleSel.onchange === 'function') roleSel.onchange();
            roleSel.dispatchEvent(new Event('change'));
          }
        }
        if (codeInfoEl) {
          codeInfoEl.style.color = '#14304f';
          codeInfoEl.innerHTML = '<i class="bi bi-check-circle"></i> Kode valid' +
            (res.nama ? ' ' + escapeHtml(res.nama) : '') +
            (res.freeze_pending
              ? '. Identitas akan dikunci pada madrasah yang Anda isi.'
              : dikunci
                ? '. Identitas sudah terkunci pada kode ini.'
                : '. Identitas (nama/madrasah/kabupaten) silakan isi sendiri di bawah.');
        }
      } else {
        var st = (res && res.status) || '';
        if (st === 'ALREADY_USED') {
          if (codeInfoEl) { codeInfoEl.style.color = '#c0392b'; codeInfoEl.textContent = (res.message || 'Kode sudah dipakai') + ' — gunakan menu Login.'; }
        } else if (st === 'REVOKED') {
          if (codeInfoEl) { codeInfoEl.style.color = '#c0392b'; codeInfoEl.textContent = 'Kode telah dicabut Admin.'; }
        } else if (st === 'INVALID_CODE') {
          if (codeInfoEl) { codeInfoEl.style.color = '#c0392b'; codeInfoEl.textContent = 'Kode tidak ditemukan di server.'; }
        } else {
          if (codeInfoEl) { codeInfoEl.style.color = '#888'; codeInfoEl.textContent = (res && res.message) || 'Kode akan diverifikasi saat aktivasi.'; }
        }
      }
    }

    if (codeInput) {
      codeInput.addEventListener('blur', checkCodeAndFill);
      codeInput.addEventListener('change', checkCodeAndFill);
    }

    document.getElementById('btn-reg-submit').addEventListener('click', async function () {
      var errEl = document.getElementById('auth-reg-err');
      var infoEl = document.getElementById('auth-reg-info');
      var btn = document.getElementById('btn-reg-submit');
      var unameEl = document.getElementById('reg-username');
      var unameErrEl = document.getElementById('reg-username-err');
      var code = document.getElementById('reg-code').value.trim().toUpperCase();
      var role = document.getElementById('reg-role').value;
      var username = unameEl.value.trim().toLowerCase();
      var fullname = document.getElementById('reg-fullname').value.trim();
      var madrasah = document.getElementById('reg-madrasah').value.trim();
      var kabupaten = document.getElementById('reg-kabupaten').value.trim();
      var password = document.getElementById('reg-password').value;
      var confirm = document.getElementById('reg-confirm').value;

      errEl.textContent = '';
      infoEl.textContent = '';

      // Keterangan merah khusus di bawah kolom username.
      function setUsernameError(msg) {
        if (!unameErrEl) return;
        if (msg) {
          unameErrEl.textContent = msg;
          unameErrEl.style.display = 'block';
          unameEl.style.borderColor = '#c0392b';
          unameEl.focus();
        } else {
          unameErrEl.textContent = '';
          unameErrEl.style.display = 'none';
          unameEl.style.borderColor = '';
        }
      }
      setUsernameError('');

      if (!code || !username || !fullname || !madrasah || !password) {
        if (!username) setUsernameError('Username wajib diisi.');
        errEl.textContent = 'Harap isi semua kolom yang wajib (kode, username, nama lengkap, nama madrasah, password)!';
        return;
      }
      if (role !== 'trial' && !validateCodeFormat(code)) {
        errEl.textContent = 'Format kode aktivasi tidak valid! Format: PKG-XXXX-XXXX';
        return;
      }
      if (username.length < 3) {
        setUsernameError('Username minimal 3 karakter.');
        errEl.textContent = 'Username minimal 3 karakter!';
        return;
      }
      if (username.length > 60) {
        setUsernameError('Username maksimal 60 karakter.');
        errEl.textContent = 'Username maksimal 60 karakter!';
        return;
      }
      if (password.length < 6) {
        errEl.textContent = 'Password minimal 6 karakter!';
        return;
      }
      if (password !== confirm) {
        errEl.textContent = 'Konfirmasi password tidak cocok!';
        return;
      }

      // Kalau role = 'trial', langsung mulai trial tanpa perlu kode aktivasi.
      if (role === 'trial') {
        startTrial({ username: username, fullname: fullname, madrasah: madrasah, kabupaten: kabupaten, password: password });
        alert('Mode Trial 3 hari diaktifkan!\n\nSilakan login dengan akun yang barusan dibuat.\n\nSemua dokumen cetak/PDF/DOCX akan diberi watermark TRIAL selama masa trial.');
        location.hash = '#/';
        location.reload();
        return;
      }

      // Validasi format kode aktivasi: PKG-XXXX-XXXX (alphanumeric, no I/O/0/1)
      if (!validateCodeFormat(code)) {
        errEl.textContent = 'Format kode aktivasi tidak valid! Format: PKG-XXXX-XXXX';
        return;
      }

      // --- VALIDASI KODE KE SUPABASE ---
      if (!window.SupabaseSync || !window.SupabaseSync.hasConfig()) {
        errEl.textContent = 'Server aktivasi tidak terkonfigurasi. Hubungi Admin.';
        return;
      }

      btn.disabled = true;
      btn.textContent = 'Membuat akun...';
      infoEl.textContent = 'Membuat akun di server...';

      var deviceId = getDeviceId();

      // MIGRASI AKUN LAMA (sistem 1 kode = 1 perangkat).
      // Kalau perangkat ini dulu sudah mengaktivasi kode yang sama, jangan buat akun
      // baru — klaim kode lama menjadi AKUN agar bisa dipakai dari perangkat lain.
      var storedCode = (localStorage.getItem(KEY_ACTIVATION_CODE) || '').trim().toUpperCase();
      var isLegacyDevice = localStorage.getItem(KEY_ACTIVATED) === 'true' && storedCode === code;
      var result;
      if (isLegacyDevice && window.SupabaseSync.claimAccount) {
        infoEl.textContent = 'Mengubah aktivasi lama menjadi akun...';
        result = await window.SupabaseSync.claimAccount(
          code,
          username,
          password,
          deviceId,
          navigator.userAgent || '',
          fullname,
          madrasah,
          kabupaten,
          (role && role !== 'trial') ? role : null
        );
        if (result && result.ok) {
          result.message = 'Akun lama berhasil diubah menjadi akun server. Sekarang bisa login dari perangkat mana pun.';
        } else if (result && result.status === 'ALREADY_USED') {
          // Kode sudah diklaim (mungkin dari perangkat ini sebelumnya) → lanjut login biasa.
          result = null;
        }
      }

      if (!result) {
        result = await window.SupabaseSync.activateAccount(
          code,
          username,
          password,
          deviceId,
          navigator.userAgent || '',
          fullname,
          madrasah,
          kabupaten,
          (role && role !== 'trial') ? role : null
        );
      }

      btn.disabled = false;
      btn.textContent = 'Aktifkan & Daftar Akun';

      if (result && result.ok) {
        // Akun dibuat di server. Simpan identitas (dari SERVER, bukan input klien)
        // + tandai teraktivasi. Password TIDAK disimpan di perangkat.
        var acc = result.account || {};
        localStorage.setItem(KEY_ACTIVATED, 'true');
        localStorage.setItem(KEY_ACTIVATION_CODE, code);
        localStorage.setItem(KEY_USER_ROLE, acc.role || role);
        localStorage.setItem(KEY_USER_USERNAME, acc.username || username);
        localStorage.setItem(KEY_USER_FULLNAME, acc.nama || fullname);
        localStorage.setItem(KEY_USER_MADRASAH, acc.madrasah || madrasah);
        localStorage.setItem(KEY_USER_KABUPATEN, acc.kabupaten || kabupaten);
        if (result.identity_locked === true) localStorage.setItem(KEY_IDENTITY_LOCKED, '1');
        localStorage.setItem(KEY_ACCOUNT_VERIFIED, String(Date.now()));

        alert('Akun berhasil dibuat!\n\nUsername: ' + (acc.username || username) +
          '\n\nSilakan login. Akun ini bisa dipakai di perangkat mana pun.');
        location.hash = '#/';
        location.reload();
      } else {
        var st = (result && result.status) || '';
        var msg = (result && result.message) || '';
        if (st === 'INVALID_CODE') {
          errEl.textContent = 'Kode aktivasi tidak ditemukan di server. Periksa kembali kode Anda.';
        } else if (st === 'ALREADY_USED') {
          errEl.textContent = msg || 'Kode ini sudah dipakai untuk membuat akun. Satu kode hanya untuk satu akun.';
        } else if (st === 'USERNAME_TAKEN') {
          errEl.textContent = msg || 'Username sudah dipakai. Pilih username lain.';
        } else if (st === 'REVOKED') {
          errEl.textContent = 'Kode aktivasi telah dicabut (revoke) oleh Admin.';
        } else if (st === 'IDENTITY_LOCKED') {
          errEl.textContent = msg || 'Kode ini terkunci untuk satu madrasah. Hubungi Admin bila datanya keliru.';
        } else {
          errEl.textContent = 'Gagal aktivasi: ' + (msg || 'kesalahan tidak diketahui') + '. Cek koneksi internet.';
        }
      }
    });
  }

  // Validasi format kode: PKG-XXXX-XXXX (4 huruf/angka per segmen, exclude I,O,0,1)
  function validateCodeFormat(code) {
    return /^PKG-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(code);
  }

  // TRUE kalau perangkat ini punya aktivasi LAMA (sistem 1 kode = 1 perangkat)
  // yang belum pernah terverifikasi menjadi akun server (1 kode = 1 akun).
  // Dipakai untuk auto-detect pengguna lama di halaman login & halaman Pengaturan.
  function legacyNeedsMigration() {
    try {
      if (localStorage.getItem(KEY_ACCOUNT_VERIFIED)) return false;
      if (localStorage.getItem(KEY_ACTIVATED) !== 'true') return false;
      if (isTrial()) return false;
      var c = (localStorage.getItem(KEY_ACTIVATION_CODE) || '').trim();
      var u = (localStorage.getItem(KEY_USER_USERNAME) || '').trim();
      return !!(c && u);
    } catch (e) { return false; }
  }

  // 2. Screen Login Akun (Username + Password) — 100% localStorage
  function renderLoginScreen() {
    var overlay = document.getElementById('pkg-auth-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'pkg-auth-overlay';
      document.body.appendChild(overlay);
    }

    // Clear session supaya back button tidak auto-login
    localStorage.removeItem(KEY_LOGGED_IN);

    var regName = localStorage.getItem(KEY_USER_FULLNAME) || '';

    overlay.innerHTML = '\
      <style>\
        #pkg-auth-overlay {\
          position: fixed; inset: 0; z-index: 3000;\
          background: linear-gradient(135deg, #14304f 0%, #1e40af 100%);\
          display: flex; align-items: flex-start; justify-content: center; overflow-y: auto;\
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;\
          padding: 1rem;\
        }\
        .auth-card {\
          background: #fff; border-radius: 12px; padding: 2rem;\
          width: 100%; max-width: 400px;\
          box-shadow: 0 12px 40px rgba(0,0,0,.25);\
        }\
        .auth-logo { text-align: center; margin-bottom: 1.5rem; }\
        .auth-logo i { font-size: 3rem; color: #1e40af; }\
        .auth-logo h2 { margin: 0.5rem 0 0; color: #1e40af; font-size: 1.5rem; font-weight: bold; }\
        .auth-logo p { margin: 0; color: #666; font-size: 0.85rem; }\
        .form-group { margin-bottom: 1.25rem; }\
        .form-group label { display: block; font-size: 0.85rem; font-weight: 600; margin-bottom: 0.25rem; color: #333; }\
        .form-group input {\
          width: 100%; padding: 0.65rem; border: 2px solid #ddd; border-radius: 8px; outline: none; font-size: 1rem;\
        }\
        .form-group input:focus { border-color: #14304f; }\
        .pw-wrap { position: relative; }\
        .pw-wrap input { padding-right: 2.6rem; }\
        .pw-toggle {\
          position: absolute; top: 0; right: 0; height: 100%; width: 2.6rem;\
          display: flex; align-items: center; justify-content: center;\
          background: transparent; border: 0; padding: 0; cursor: pointer;\
          color: #666; font-size: 1.1rem; line-height: 1;\
        }\
        .pw-toggle:hover { color: #14304f; }\
        .pw-toggle:focus { outline: none; color: #14304f; }\
        .btn-auth-submit {\
          width: 100%; background: #14304f; color: white; border: 0;\
          padding: 0.75rem; border-radius: 8px; font-weight: 600; cursor: pointer;\
          font-size: 1rem; transition: background 0.2s;\
        }\
        .btn-auth-submit:hover { background: #0e2338; }\
        .btn-auth-submit:disabled { background: #999; cursor: not-allowed; }\
        .auth-err { color: #c0392b; font-size: 0.85rem; min-height: 1.2rem; margin-bottom: 0.5rem; text-align: center; }\
      </style>\
      <div class="auth-card">\
        <div class="auth-logo">\
          <i class="bi bi-shield-lock"></i>\
          <h2>Login Pengguna</h2>\
          <p>' + escapeHtml(regName ? 'Selamat datang, ' + regName : 'PKG Pokjawas Madrasah') + '</p>\
        </div>\
        <div class="auth-err" id="auth-login-err"></div>\
        <div id="auth-login-hint" style="display:none; background:#fff8e1; border:1px solid #ffe082; border-radius:8px; padding:.6rem .75rem; font-size:.8rem; color:#7a5c00; margin-bottom:.9rem; line-height:1.4;"></div>\
        <div class="form-group">\
          <label>Username</label>\
          <input id="login-username" type="text" placeholder="Username" autocomplete="off">\
        </div>\
        <div class="form-group">\
          <label>Password</label>\
          <div class="pw-wrap">\
            <input id="login-password" type="password" placeholder="Password" autocomplete="off">\
            <button type="button" class="pw-toggle" data-target="login-password" aria-label="Lihat password" title="Lihat password"><i class="bi bi-eye"></i></button>\
          </div>\
        </div>\
        <button class="btn-auth-submit" id="btn-login">Masuk</button>\
        <div style="text-align:center; margin-top:.6rem; font-size:.85rem;">\
          <a id="link-forgot-pass" style="color:#1e40af; cursor:pointer; text-decoration:underline; font-weight:600;">Lupa Password?</a>\
        </div>\
        <div style="text-align:center; margin-top:1rem; font-size:.85rem;">\
          <a id="link-to-activation" style="color:#14304f; cursor:pointer; text-decoration:none; font-weight:600;">Belum Punya Akun? Aktivasi di sini</a>\
        </div>\
        <div style="text-align:center; margin-top:1.25rem; padding-top:1rem; border-top:1px dashed #ddd;">\
          <button id="btn-login-trial" type="button" style="width:100%; background:#6c757d; color:white; border:0; padding:.65rem; border-radius:8px; font-weight:600; cursor:pointer; font-size:.95rem;">\
            <i class="bi bi-clock-history"></i> Coba Trial (3 Hari)\
          </button>\
          <div style="font-size:.75rem; color:#888; margin-top:.5rem;">Akses penuh 3 hari dengan watermark "TRIAL" pada dokumen.</div>\
        </div>\
      </div>';

    var btn = document.getElementById('btn-login');
    var errEl = document.getElementById('auth-login-err');
    var userInput = document.getElementById('login-username');
    var passInput = document.getElementById('login-password');

    // Toggle lihat/sembunyikan password (ikon mata) — sama seperti halaman aktivasi
    overlay.querySelectorAll('.pw-toggle').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var inp = document.getElementById(btn.getAttribute('data-target'));
        if (!inp) return;
        var show = inp.type === 'password';
        inp.type = show ? 'text' : 'password';
        var ic = btn.querySelector('i');
        if (ic) ic.className = show ? 'bi bi-eye-slash' : 'bi bi-eye';
        var lbl = show ? 'Sembunyikan password' : 'Lihat password';
        btn.setAttribute('aria-label', lbl);
        btn.setAttribute('title', lbl);
      });
    });

    // Petunjuk: tampilkan username yang terdaftar di perangkat ini supaya tidak tertukar
    // dengan nama madrasah / nama lengkap.
    var hintEl = document.getElementById('auth-login-hint');
    var storedUserHint = localStorage.getItem(KEY_USER_USERNAME);
    if (hintEl && storedUserHint) {
      hintEl.style.display = 'block';
      hintEl.innerHTML = 'Username akun di perangkat ini: <b>' + escapeHtml(storedUserHint) + '</b><br>' +
        'Isi kolom di bawah dengan username itu ya, Pak. Nama madrasah / nama lengkap tidak bisa dipakai sebagai username. ' +
        '<a id="fill-username" style="color:#7a5c00; font-weight:700; text-decoration:underline; cursor:pointer;">Isi otomatis</a>';
      var fillLink = document.getElementById('fill-username');
      if (fillLink) {
        fillLink.addEventListener('click', function () {
          userInput.value = storedUserHint;
          passInput.focus();
        });
      }
    }

    // AUTO-DETECT PENGGUNA LAMA (sistem 1 kode = 1 perangkat).
    // Akun lama ada di perangkat ini tapi belum tersimpan di server → tawarkan
    // migrasi sekali klik supaya bisa login dari perangkat mana pun.
    function legacyHint() {
      if (!legacyNeedsMigration()) return '';
      return '<br><span style="font-size:.78rem;color:#7a5c00;">Akun lama ini belum tersimpan di server. Gunakan tombol <b>Simpan Akun ke Server</b> (kuning) di atas.</span>';
    }

    // Form klaim akun lama langsung di halaman login (menggantikan prompt berurutan).
    // Dipicu dari tombol kuning "Simpan Akun ke Server" atau saat login gagal (NO_ACCOUNT).
    function showInlineClaim(prefillUsername) {
      if (document.getElementById('claim-form-box')) return;
      var _err = document.getElementById('auth-login-err');
      if (_err) _err.textContent = '';
      var storedCode = (localStorage.getItem(KEY_ACTIVATION_CODE) || '').trim().toUpperCase();
      var storedUser = (localStorage.getItem(KEY_USER_USERNAME) || (prefillUsername || '')).trim();
      var box = document.createElement('div');
      box.id = 'claim-form-box';
      box.style.cssText = 'background:#fff8e1;border:1px solid #ffe082;border-radius:10px;padding:.9rem;margin-bottom:1rem;';
      box.innerHTML =
        '<div style="font-weight:800;color:#92600a;font-size:.9rem;margin-bottom:.4rem;"><i class="bi bi-cloud-arrow-up"></i> Simpan Akun Lama ke Server</div>' +
        '<div style="font-size:.78rem;color:#6b5300;line-height:1.4;margin-bottom:.6rem;">Sistem baru memakai <b>1 kode = 1 akun</b>. Buat password untuk akun Anda supaya bisa login dari perangkat mana pun. Cukup sekali, dari perangkat ini.</div>' +
        '<div class="form-group" style="margin-bottom:.5rem;"><label>Kode Aktivasi</label><input id="claim-code" type="text" value="' + escapeHtml(storedCode) + '" readonly style="background:#f2f2f2;"></div>' +
        '<div class="form-group" style="margin-bottom:.5rem;"><label>Username</label><input id="claim-username" type="text" value="' + escapeHtml(storedUser) + '" readonly style="background:#f2f2f2;"></div>' +
        '<div class="form-group" style="margin-bottom:.5rem;"><label>Password Baru (min. 6 karakter)</label><div class="pw-wrap"><input id="claim-password" type="password" placeholder="Password baru"><button type="button" class="pw-toggle" data-target="claim-password" aria-label="Lihat password"><i class="bi bi-eye"></i></button></div></div>' +
        '<div class="form-group" style="margin-bottom:.6rem;"><label>Ulangi Password</label><input id="claim-confirm" type="password" placeholder="Ulangi password"></div>' +
        '<div id="claim-status" style="font-size:.78rem;min-height:1.1rem;margin-bottom:.45rem;"></div>' +
        '<button id="btn-claim-submit" class="btn-auth-submit" style="margin-top:0;background:#f59e0b;color:#14304f;">Simpan Akun ke Server</button>' +
        '<div style="text-align:center;margin-top:.5rem;"><a id="claim-cancel" style="font-size:.8rem;color:#14304f;cursor:pointer;text-decoration:underline;">Batal</a></div>';
      var firstFormGroup = overlay.querySelector('.form-group');
      if (firstFormGroup && firstFormGroup.parentNode) firstFormGroup.parentNode.insertBefore(box, firstFormGroup);
      box.querySelectorAll('.pw-toggle').forEach(function (b) {
        b.addEventListener('click', function () {
          var inp = document.getElementById(b.getAttribute('data-target'));
          if (!inp) return;
          var show = inp.type === 'password';
          inp.type = show ? 'text' : 'password';
          var ic = b.querySelector('i'); if (ic) ic.className = show ? 'bi bi-eye-slash' : 'bi bi-eye';
        });
      });
      var stBox = document.getElementById('claim-status');
      var btnSubmit = document.getElementById('btn-claim-submit');
      var pwdEl = document.getElementById('claim-password');
      var confEl = document.getElementById('claim-confirm');
      var cancelEl = document.getElementById('claim-cancel');
      if (cancelEl) cancelEl.addEventListener('click', function () { box.remove(); });
      btnSubmit.addEventListener('click', async function () {
        var p1 = pwdEl.value || '';
        var p2 = confEl.value || '';
        if (p1.length < 6) { stBox.style.color = '#c0392b'; stBox.textContent = 'Password minimal 6 karakter.'; return; }
        if (p1 !== p2) { stBox.style.color = '#c0392b'; stBox.textContent = 'Konfirmasi password tidak cocok.'; return; }
        btnSubmit.disabled = true;
        stBox.style.color = '#1e40af'; stBox.textContent = 'Menyimpan ke server...';
        await claimLegacyAccount(function (ok, msg) {
          if (ok) {
            stBox.style.color = '#0a6832'; stBox.textContent = msg || 'Berhasil! Memuat ulang...';
            btnSubmit.textContent = 'Berhasil — memuat ulang...';
            setTimeout(function () { location.reload(); }, 1300);
          } else {
            btnSubmit.disabled = false;
            stBox.style.color = '#c0392b'; stBox.textContent = msg || 'Gagal. Coba lagi.';
          }
        }, p1);
      });
    }

    // Form Lupa Password: verifikasi pakai KODE AKTIVASI akun (1 kode = 1 akun).
    function showForgotForm() {
      var box0 = document.getElementById('forgot-form-box');
      if (box0) { box0.style.display = 'block'; return; }
      var _err0 = document.getElementById('auth-login-err');
      if (_err0) _err0.textContent = '';
      var preUser = (userInput.value || localStorage.getItem(KEY_USER_USERNAME) || '').trim();
      var box = document.createElement('div');
      box.id = 'forgot-form-box';
      box.style.cssText = 'background:#eef4ff;border:1px solid #b9d0f5;border-radius:10px;padding:.9rem;margin-bottom:1rem;';
      box.innerHTML =
        '<div style="font-weight:800;color:#14304f;font-size:.9rem;margin-bottom:.4rem;"><i class="bi bi-key"></i> Lupa Password</div>' +
        '<div style="font-size:.78rem;color:#3b4a63;line-height:1.4;margin-bottom:.6rem;">Masukkan <b>username</b> dan <b>kode aktivasi</b> akun Anda, lalu buat password baru. Kode aktivasi adalah kode yang Anda pakai saat mendaftar (format PKG-XXXX-XXXX).</div>' +
        '<div class="form-group" style="margin-bottom:.5rem;"><label>Username</label><input id="fp-username" type="text" placeholder="Username akun" value="' + escapeHtml(preUser) + '"></div>' +
        '<div class="form-group" style="margin-bottom:.5rem;"><label>Kode Aktivasi</label><input id="fp-code" type="text" placeholder="PKG-XXXX-XXXX" style="text-transform:uppercase;"></div>' +
        '<div class="form-group" style="margin-bottom:.5rem;"><label>Password Baru (min. 6 karakter)</label><div class="pw-wrap"><input id="fp-password" type="password" placeholder="Password baru"><button type="button" class="pw-toggle" data-target="fp-password" aria-label="Lihat password"><i class="bi bi-eye"></i></button></div></div>' +
        '<div class="form-group" style="margin-bottom:.6rem;"><label>Ulangi Password Baru</label><input id="fp-confirm" type="password" placeholder="Ulangi password"></div>' +
        '<div id="fp-status" style="font-size:.78rem;min-height:1.1rem;margin-bottom:.45rem;"></div>' +
        '<button id="btn-fp-submit" class="btn-auth-submit" style="margin-top:0;">Simpan Password Baru</button>' +
        '<div style="text-align:center;margin-top:.5rem;"><a id="fp-cancel" style="font-size:.8rem;color:#14304f;cursor:pointer;text-decoration:underline;">Batal</a></div>';
      var firstFormGroup = overlay.querySelector('.form-group');
      if (firstFormGroup && firstFormGroup.parentNode) firstFormGroup.parentNode.insertBefore(box, firstFormGroup);
      box.querySelectorAll('.pw-toggle').forEach(function (b) {
        b.addEventListener('click', function () {
          var inp = document.getElementById(b.getAttribute('data-target'));
          if (!inp) return;
          var show = inp.type === 'password';
          inp.type = show ? 'text' : 'password';
          var ic = b.querySelector('i'); if (ic) ic.className = show ? 'bi bi-eye-slash' : 'bi bi-eye';
        });
      });
      var stBox = document.getElementById('fp-status');
      var btnSubmit = document.getElementById('btn-fp-submit');
      var userEl = document.getElementById('fp-username');
      var codeEl = document.getElementById('fp-code');
      var pwdEl = document.getElementById('fp-password');
      var confEl = document.getElementById('fp-confirm');
      var cancelEl = document.getElementById('fp-cancel');
      if (cancelEl) cancelEl.addEventListener('click', function () { box.remove(); });
      btnSubmit.addEventListener('click', async function () {
        var u = (userEl.value || '').trim().toLowerCase();
        var c = (codeEl.value || '').trim().toUpperCase();
        var p1 = pwdEl.value || '';
        var p2 = confEl.value || '';
        if (!u || !c) { stBox.style.color = '#c0392b'; stBox.textContent = 'Username dan kode aktivasi wajib diisi.'; return; }
        if (p1.length < 6) { stBox.style.color = '#c0392b'; stBox.textContent = 'Password minimal 6 karakter.'; return; }
        if (p1 !== p2) { stBox.style.color = '#c0392b'; stBox.textContent = 'Konfirmasi password tidak cocok.'; return; }
        if (!window.SupabaseSync || !window.SupabaseSync.resetPasswordByCode) {
          stBox.style.color = '#c0392b'; stBox.textContent = 'Aplikasi perlu dimuat ulang (versi lama). Tutup lalu buka kembali.';
          return;
        }
        btnSubmit.disabled = true;
        stBox.style.color = '#1e40af'; stBox.textContent = 'Menyimpan...';
        var res = null;
        try {
          var timeout = new Promise(function (_, reject) { setTimeout(function () { reject(new Error('timeout')); }, 10000); });
          res = await Promise.race([window.SupabaseSync.resetPasswordByCode(u, c, p1), timeout]);
        } catch (e) { res = null; }
        if (res === null || res === undefined) {
          btnSubmit.disabled = false;
          stBox.style.color = '#c0392b'; stBox.textContent = 'Server tidak terjangkau. Periksa koneksi internet, lalu coba lagi.';
          return;
        }
        if (res.ok) {
          stBox.style.color = '#0a6832'; stBox.textContent = 'Berhasil! Password diganti. Silakan login dengan password baru.';
          btnSubmit.textContent = 'Berhasil';
          setTimeout(function () { box.remove(); }, 1600);
          return;
        }
        btnSubmit.disabled = false;
        stBox.style.color = '#c0392b';
        stBox.textContent = res.message || 'Gagal mengganti password. Periksa data Anda.';
      });
    }

    if (legacyNeedsMigration()) {
      legacyBox.id = 'legacy-migrate-box';
      legacyBox.style.cssText = 'background:#fff8e1;border:1px solid #ffe082;border-radius:8px;padding:.75rem .85rem;font-size:.82rem;color:#6b5300;margin-bottom:1rem;line-height:1.45;';
      legacyBox.innerHTML =
        '<b><i class="bi bi-arrow-repeat"></i> Akun lama terdeteksi di perangkat ini</b><br>' +
        'Sistem kini memakai <b>1 kode = 1 akun</b>. Simpan akun Anda ke server (sekali saja, dari perangkat ini) agar bisa login dari HP/laptop mana pun.<br>' +
        '<button id="btn-legacy-migrate" type="button" style="width:100%;margin-top:.55rem;background:#f59e0b;border:0;color:#fff;padding:.5rem;border-radius:8px;font-weight:700;cursor:pointer;font-size:.85rem;">' +
        '<i class="bi bi-cloud-arrow-up"></i> Simpan Akun ke Server</button>' +
        '<div id="legacy-migrate-status" style="margin-top:.45rem;font-size:.78rem;"></div>';
      var firstFormGroup = overlay.querySelector('.form-group');
      if (firstFormGroup) {
        firstFormGroup.parentNode.insertBefore(legacyBox, firstFormGroup);
      }
      var btnLegacyMig = document.getElementById('btn-legacy-migrate');
      if (btnLegacyMig) {
        btnLegacyMig.addEventListener('click', function () {
          var b = document.getElementById('legacy-migrate-box');
          if (b) b.style.display = 'none';
          showInlineClaim();
        });
      }
    }

    async function doLogin() {
      var username = userInput.value.trim().toLowerCase();
      var password = passInput.value;
      errEl.textContent = '';

      if (!username || !password) {
        errEl.textContent = 'Isi username dan password.';
        return;
      }

      // Login admin SELALU via server (Worker) — tidak ada login offline/cache.
      errEl.textContent = 'Memeriksa akun...';
      var res = null;
      try {
        var timeout = new Promise(function (_, reject) {
          setTimeout(function () { reject(new Error('timeout')); }, 8000);
        });
        res = await Promise.race([adminLogin(username, password), timeout]);
      } catch (e) { res = null; }

      if (res && res.ok) {
        localStorage.setItem(KEY_ADMIN_LOGGED_IN, 'true');
        localStorage.setItem(KEY_ADMIN_USERNAME, res.username || username);
        localStorage.setItem(KEY_ADMIN_NAMA, res.nama || username);
        // Sinkronkan user session ke admin supaya navigasi tetap konsisten
        localStorage.setItem(KEY_USER_ROLE, 'admin');
        localStorage.setItem(KEY_USER_USERNAME, res.username || username);
        localStorage.setItem(KEY_USER_FULLNAME, res.nama || username);
        localStorage.setItem(KEY_LOGGED_IN, 'true');
        var ov = document.getElementById('pkg-auth-overlay');
        if (ov) ov.remove();
        window.location.hash = '#/kelola-aktivasi';
        if (typeof window.render === 'function') window.render();
        return;
      }

      if (res === null || res === undefined) {
        // Server tidak terjangkau (timeout/jaringan). Jangan fallback diam-diam ke lokal.
        errEl.textContent = 'Server tidak terjangkau. Periksa koneksi internet, lalu coba lagi.';
        return;
      }

      if (res.message && res.message.indexOf('Terlalu banyak') >= 0) {
        errEl.textContent = res.message;
        return;
      }

      // Server menjawab tapi kredensial bukan admin valid → coba sebagai akun pengguna (online).
      return tryServerUserLogin(username, password);
    }

    // Tambal jalur login pengguna LAMA (sistem 1 kode = 1 perangkat).
    // Akun mereka hanya tersimpan di perangkat ini, belum ada di server.
    // Supaya tidak terkunci: kalau server bilang akun tidak ada (NO_ACCOUNT) dan
    // data lokal cocok, izinkan masuk + arahkan untuk klaim kode jadi akun server
    // agar bisa login dari perangkat lain.
    function tryLegacyLocalFallback(username, password, st, msg) {
      var storedUsername = localStorage.getItem(KEY_USER_USERNAME);
      var storedHash = localStorage.getItem(KEY_USER_PASSWORD_HASH);
      if (!storedUsername || !storedHash) {
        errEl.textContent = msg || 'Akun tidak ditemukan di server. Pastikan username benar, atau aktivasi dulu.';
        return false;
      }
      if (username !== storedUsername) {
        errEl.innerHTML = 'Username tidak ditemukan. Username yang terdaftar di perangkat ini: <b>' + escapeHtml(storedUsername) + '</b>.' + legacyHint();
        return true;
      }
      if (fnv1aHash(password) !== storedHash) {
        errEl.innerHTML = 'Password salah.' + legacyHint();
        return true;
      }

      localStorage.setItem(KEY_LOGGED_IN, 'true');
      var storedCode = localStorage.getItem(KEY_ACTIVATION_CODE);
      if (st === 'NO_ACCOUNT' && storedCode) {
        try {
          sessionStorage.setItem('pkg_legacy_migrate_prompt', '1');
        } catch (e) {}
      }
      var ov = document.getElementById('pkg-auth-overlay');
      if (ov) ov.remove();
      if (typeof window.render === 'function') window.render();
      return true;
    }

    // Login pengguna diverifikasi ke SERVER (akun bisa dipakai di perangkat mana pun).
    // Identitas (nama/madrasah/kabupaten/role) berasal dari server dan dikunci.
    async function tryServerUserLogin(username, password) {
      if (!window.SupabaseSync || !window.SupabaseSync.hasConfig()) {
        errEl.textContent = 'Server tidak terkonfigurasi. Hubungi Admin.';
        return;
      }
      if (!window.SupabaseSync.loginAccount) {
        errEl.textContent = 'Aplikasi perlu dimuat ulang (versi lama). Tutup lalu buka kembali. ';
        return;
      }

      errEl.textContent = 'Memeriksa akun...';
      var res = null;
      try {
        var timeout = new Promise(function (_, reject) {
          setTimeout(function () { reject(new Error('timeout')); }, 10000);
        });
        res = await Promise.race([
          window.SupabaseSync.loginAccount(username, password, getDeviceId(), navigator.userAgent || ''),
          timeout
        ]);
      } catch (e) { res = null; }

      if (res === null || res === undefined) {
        errEl.textContent = 'Server tidak terjangkau. Periksa koneksi internet, lalu coba lagi.';
        return;
      }

      if (res && res.ok && res.account) {
        applyServerAccount(res.account);
        localStorage.setItem(KEY_ACTIVATED, 'true');
        localStorage.setItem(KEY_ACCOUNT_VERIFIED, String(Date.now()));
        localStorage.setItem(KEY_LOGGED_IN, 'true');
        var ov = document.getElementById('pkg-auth-overlay');
        // Tarik data dari server SEBELUM overlay ditutup, supaya data perangkat
        // baru sudah tampil saat aplikasi terbuka. Dibatasi 6 detik agar tidak
        // menggantung saat jaringan lambat.
        try {
          await Promise.race([
            pullServerData(),
            new Promise(function (res2) { setTimeout(res2, 6000); })
          ]);
        } catch (e) {}
        if (ov) ov.remove();
        if (typeof window.render === 'function') window.render();
        return;
      }

      var st = (res && res.status) || '';
      var msg = (res && res.message) || '';
      // Pengguna LAMA: akunnya belum ada di server.
      if (st === 'NO_ACCOUNT') {
        // 1) Data lama di perangkat ini cocok → izinkan masuk lokal supaya tidak terkunci.
        if (tryLegacyLocalFallback(username, password, st, msg)) return;
        // 2) Perangkat ini punya aktivasi lama → tawarkan klaim jadi akun server (form langsung).
        if (legacyNeedsMigration()) { showInlineClaim(username); return; }
        errEl.innerHTML = 'Akun tidak ditemukan di server. Pastikan username benar, atau aktivasi dulu.' + legacyHint();
        return;
      }
      if (st === 'WRONG_PASSWORD') {
        errEl.textContent = 'Password salah.';
      } else if (st === 'REVOKED') {
        errEl.textContent = 'Akun ini diblokir Admin. Hubungi Admin.';
      } else if (msg && msg.indexOf('Terlalu banyak') >= 0) {
        errEl.textContent = msg;
      } else {
        errEl.textContent = msg || 'Gagal login. Coba lagi.';
      }
    }

    // Simpan identitas akun dari SERVER ke localStorage (sumber kebenaran = server).
    function applyServerAccount(acc) {
      if (!acc) return;
      localStorage.setItem(KEY_USER_USERNAME, acc.username || '');
      localStorage.setItem(KEY_USER_FULLNAME, acc.nama || '');
      localStorage.setItem(KEY_USER_MADRASAH, acc.madrasah || '');
      localStorage.setItem(KEY_USER_KABUPATEN, acc.kabupaten || '');
      localStorage.setItem(KEY_USER_ROLE, acc.role || '');
      if (acc.identity_locked === true) {
        localStorage.setItem(KEY_IDENTITY_LOCKED, '1');
      } else if (acc.identity_locked === false) {
        localStorage.removeItem(KEY_IDENTITY_LOCKED);
      }
    }

    // Setelah login berhasil: tarik data penilaian dari server.
    // Perangkat baru -> data muncul. Perangkat lama yang punya data lokal tapi
    // server kosong -> data lokal otomatis diunggah (migrasi tanpa export manual).
    async function pullServerData() {
      if (!window.PKGSync) return;
      try {
        var r = await window.PKGSync.pullAll();
        if (r && (r.applied > 0)) {
          // Data berubah dari server -> muat ulang tampilan agar angka ikut segar
          try { if (typeof window.render === 'function') window.render(); } catch (e) {}
        }
      } catch (e) {
        console.warn('Sinkronisasi data gagal:', e);
      }
    }

    // (Dihapus) tryLocalAdminLogin — login offline admin sudah tidak diizinkan.
    // Admin wajib login via server setiap kali sesi (8 jam) berakhir.

    // (Dipakai hanya saat trial/offline) — login lokal lama, dipertahankan untuk mode trial.
    function tryLocalLogin(username, password) {
      errEl.textContent = '';
      var storedUsername = localStorage.getItem(KEY_USER_USERNAME);
      var storedHash = localStorage.getItem(KEY_USER_PASSWORD_HASH);

      if (!storedUsername) {
        errEl.textContent = 'Belum ada akun terdaftar. Silakan aktivasi terlebih dahulu.';
        return;
      }
      if (username !== storedUsername) {
        errEl.innerHTML = 'Username tidak ditemukan. Username yang terdaftar di perangkat ini: <b>' + escapeHtml(storedUsername) + '</b>.';
        return;
      }
      if (fnv1aHash(password) !== storedHash) {
        errEl.textContent = 'Password salah.';
        return;
      }

      localStorage.setItem(KEY_LOGGED_IN, 'true');
      var overlay2 = document.getElementById('pkg-auth-overlay');
      if (overlay2) overlay2.remove();
      if (typeof window.render === 'function') window.render();
    }

    btn.addEventListener('click', doLogin);
    passInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); doLogin(); }
    });

    var linkForgot = document.getElementById('link-forgot-pass');
    if (linkForgot) {
      linkForgot.addEventListener('click', function (e) {
        e.preventDefault();
        showForgotForm();
      });
    }

    var linkAct = document.getElementById('link-to-activation');
    if (linkAct) {
      linkAct.addEventListener('click', function (e) {
        e.preventDefault();
        // Buka langsung, tanpa reload / ketergantungan flag di storage.
        // Akun dan data PKG lama tetap tersimpan saat berganti formulir.
        renderActivationScreen();
      });
    }

    var btnLoginTrial = document.getElementById('btn-login-trial');
    if (btnLoginTrial) {
      btnLoginTrial.addEventListener('click', function () {
        if (confirm('Mulai mode Trial? Akses penuh 3 hari, dokumen cetak ada watermark TRIAL. Setelah 3 hari harus aktivasi dengan kode resmi. Lanjutkan?')) {
          startTrial();
        }
      });
    }

    setTimeout(function () { if (userInput) userInput.focus(); }, 50);
  }

  // 3. PIN Lock Screen
  function renderLockScreen() {
    var old = document.getElementById('pkg-lock-overlay');
    if (old) old.remove();
    var overlay = document.createElement('div');
    overlay.id = 'pkg-lock-overlay';
    overlay.innerHTML = '\
      <style>\
        #pkg-lock-overlay {\
          position: fixed; inset: 0; z-index: 3000;\
          background: linear-gradient(135deg, #14304f 0%, #0f5257 100%);\
          display: flex; align-items: flex-start; justify-content: center; overflow-y: auto;\
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;\
        }\
        #pkg-lock-card {\
          background: #fff; border-radius: 12px; padding: 2rem;\
          width: 90%; max-width: 360px;\
          box-shadow: 0 12px 40px rgba(0,0,0,.25);\
          text-align: center;\
        }\
        #pkg-lock-card .lock-icon {\
          font-size: 3rem; color: #14304f;\
          width: 80px; height: 80px; line-height: 80px;\
          margin: 0 auto 1rem;\
          background: #dbe7f3; border-radius: 50%;\
        }\
        #pkg-lock-card h2 { margin: 0 0 .25rem; color: #14304f; font-size: 1.4rem; }\
        #pkg-lock-card .subtitle { color: #666; font-size: .9rem; margin-bottom: 1.5rem; }\
        #pkg-lock-card input {\
          width: 100%; font-size: 1.6rem; text-align: center; letter-spacing: .8rem;\
          padding: .6rem; border: 2px solid #dbe7f3; border-radius: 8px;\
          margin-bottom: 1rem; outline: none;\
        }\
        #pkg-lock-card input:focus { border-color: #14304f; }\
        #pkg-lock-card button.btn-primary {\
          width: 100%; background: #14304f; color: white; border: 0;\
          padding: .65rem; border-radius: 8px; font-weight: 600; cursor: pointer;\
          font-size: 1rem;\
        }\
        #pkg-lock-card button.btn-primary:hover { background: #0e2338; }\
        #pkg-lock-card .err { color: #c0392b; font-size: .85rem; min-height: 1.2rem; margin-bottom: .5rem; }\
        #pkg-lock-card .footer-link { margin-top: 1rem; font-size: .85rem; }\
        #pkg-lock-card .footer-link a { color: #14304f; text-decoration: none; cursor: pointer; }\
        #pkg-lock-card .footer-link a:hover { text-decoration: underline; }\
      </style>\
      <div id="pkg-lock-card">\
        <div class="lock-icon"><i class="bi bi-shield-lock"></i></div>\
        <h2>Aplikasi Terkunci</h2>\
        <div class="subtitle">Masukkan PIN untuk melanjutkan</div>\
        <input id="pkg-pin-input" type="password" inputmode="numeric" pattern="\\d*" maxlength="6" autocomplete="off" placeholder="\u2022\u2022\u2022\u2022">\
        <div class="err" id="pkg-pin-err"></div>\
        <button class="btn-primary" id="pkg-pin-submit">Buka Aplikasi</button>\
        <div class="footer-link">\
          <a id="pkg-pin-forgot">Lupa PIN?</a>\
        </div>\
      </div>';
    document.body.appendChild(overlay);
    var input = document.getElementById('pkg-pin-input');
    var submit = document.getElementById('pkg-pin-submit');
    var err = document.getElementById('pkg-pin-err');
    var forgot = document.getElementById('pkg-pin-forgot');

    setTimeout(function () { input.focus(); }, 50);

    async function tryUnlock() {
      var pin = input.value.trim();
      if (!pin) { err.textContent = 'Masukkan PIN terlebih dahulu.'; return; }
      submit.disabled = true;
      var ok = await verifyPin(pin);
      submit.disabled = false;
      if (!ok) {
        err.textContent = 'PIN salah. Coba lagi.';
        input.value = ''; input.focus();
        return;
      }
      unlock();
      hideLockScreen();
      if (typeof window.render === 'function') window.render();
    }

    submit.addEventListener('click', tryUnlock);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); tryUnlock(); }
    });
    forgot.addEventListener('click', function () {
      var ok = confirm(
        'Tidak ada cara recovery PIN. Pilihan satu-satunya adalah RESET semua data, registrasi akun, dan PIN.\n\n' +
        'PASTIKAN sudah backup data terlebih dahulu.\n\n' +
        'Lanjutkan reset?'
      );
      if (!ok) return;
      var ok2 = confirm('Konfirmasi sekali lagi: HAPUS semua data PKG dan PIN dari browser ini?');
      if (!ok2) return;

      var keys = Object.keys(localStorage).filter(function (k) { return k.startsWith('pkg_v1_') || k.startsWith('pkg_device_'); });
      keys.forEach(function (k) { localStorage.removeItem(k); });
      sessionStorage.clear();
      alert('Semua data PKG, PIN, dan aktivasi sudah dihapus. Halaman akan di-reloaded.');
      location.reload();
    });
  }

  function hideLockScreen() {
    var o = document.getElementById('pkg-lock-overlay');
    if (o) o.remove();
  }

  // 4. Initial PIN setup
  function promptInitialPinSetup() {
    return new Promise(function (resolve) {
      var overlay = document.createElement('div');
      overlay.id = 'pkg-pin-setup-overlay';
      overlay.innerHTML = '\
        <style>\
          #pkg-pin-setup-overlay {\
            position: fixed; inset: 0; z-index: 3000;\
            background: rgba(0,0,0,.5);\
            display: flex; align-items: flex-start; justify-content: center; overflow-y: auto; padding: 1rem;\
          }\
          #pkg-pin-setup-card {\
            background: #fff; border-radius: 12px; padding: 1.75rem;\
            width: 92%; max-width: 420px;\
            box-shadow: 0 12px 40px rgba(0,0,0,.25);\
          }\
          #pkg-pin-setup-card h3 { margin: 0 0 .5rem; color: #14304f; }\
          #pkg-pin-setup-card .desc { color: #555; font-size: .9rem; margin-bottom: 1rem; }\
          #pkg-pin-setup-card label { display: block; font-size: .85rem; font-weight: 600; margin-bottom: .25rem; color: #333; }\
          #pkg-pin-setup-card input {\
            width: 100%; font-size: 1.4rem; text-align: center; letter-spacing: .6rem;\
            padding: .5rem; border: 2px solid #dbe7f3; border-radius: 8px;\
            margin-bottom: .9rem; outline: none;\
          }\
          #pkg-pin-setup-card input:focus { border-color: #14304f; }\
          #pkg-pin-setup-card .row-btn { display: flex; gap: .5rem; margin-top: .75rem; }\
          #pkg-pin-setup-card button {\
            flex: 1; padding: .55rem; border-radius: 8px; font-weight: 600; cursor: pointer; border: 0;\
          }\
          #pkg-pin-setup-card .btn-primary { background: #14304f; color: white; }\
          #pkg-pin-setup-card .btn-secondary { background: #e9ecef; color: #333; }\
          #pkg-pin-setup-card .err { color: #c0392b; font-size: .85rem; min-height: 1.1rem; }\
        </style>\
        <div id="pkg-pin-setup-card">\
          <h3><i class="bi bi-shield-lock"></i> Atur PIN Aplikasi</h3>\
          <div class="desc">Lindungi data PKG dengan PIN 4-6 digit. PIN akan diminta setiap kali aplikasi dibuka.</div>\
          <label>PIN baru (4-6 digit)</label>\
          <input id="pkg-pin-new" type="password" inputmode="numeric" pattern="\\d*" maxlength="6" placeholder="\u2022\u2022\u2022\u2022">\
          <label>Konfirmasi PIN</label>\
          <input id="pkg-pin-confirm" type="password" inputmode="numeric" pattern="\\d*" maxlength="6" placeholder="\u2022\u2022\u2022\u2022">\
          <div class="err" id="pkg-pin-setup-err"></div>\
          <div class="row-btn">\
            <button class="btn-secondary" id="pkg-pin-skip">Nanti Saja</button>\
            <button class="btn-primary" id="pkg-pin-save">Simpan PIN</button>\
          </div>\
        </div>';
      document.body.appendChild(overlay);
      var newInput = document.getElementById('pkg-pin-new');
      var confirmInput = document.getElementById('pkg-pin-confirm');
      var err = document.getElementById('pkg-pin-setup-err');
      var skipBtn = document.getElementById('pkg-pin-skip');
      var saveBtn = document.getElementById('pkg-pin-save');

      setTimeout(function () { newInput.focus(); }, 50);

      function close(result) {
        overlay.remove();
        resolve(result);
      }

      saveBtn.addEventListener('click', async function () {
        var a = newInput.value.trim();
        var b = confirmInput.value.trim();
        if (!/^\d{4,6}$/.test(a)) { err.textContent = 'PIN harus 4-6 digit angka.'; return; }
        if (a !== b) { err.textContent = 'Konfirmasi PIN tidak cocok.'; return; }
        try {
          await setPin(a);
          close(true);
        } catch (e) {
          err.textContent = e.message || 'Gagal menyimpan PIN.';
        }
      });
      skipBtn.addEventListener('click', function () { close(false); });
      [newInput, confirmInput].forEach(function (el) {
        el.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') { e.preventDefault(); saveBtn.click(); }
        });
      });
    });
  }

  // Klaim akun lama menjadi akun server. Dipakai dari halaman Pengaturan Akun.
  // Mengembalikan hasil lewat callback: cb(ok, message).
  async function claimLegacyAccount(cb, presetPassword) {
    function done(ok, msg) { try { cb(ok, msg); } catch (e) { console.error(e); } }

    if (!window.SupabaseSync || !window.SupabaseSync.claimAccount || !window.SupabaseSync.hasConfig()) {
      done(false, 'Server tidak terkonfigurasi atau aplikasi perlu dimuat ulang (Ctrl+Shift+R).');
      return;
    }
    var code = (localStorage.getItem(KEY_ACTIVATION_CODE) || '').trim().toUpperCase();
    var username = localStorage.getItem(KEY_USER_USERNAME) || '';
    var fullname = localStorage.getItem(KEY_USER_FULLNAME) || '';
    var madrasah = localStorage.getItem(KEY_USER_MADRASAH) || '';
    var kabupaten = localStorage.getItem(KEY_USER_KABUPATEN) || '';
    var role = localStorage.getItem(KEY_USER_ROLE) || '';

    if (!code || !username) {
      done(false, 'Kode aktivasi/username tidak ditemukan di perangkat ini. Hubungi Admin untuk dibuatkan akun baru.');
      return;
    }
    var pwd = (typeof presetPassword === 'string' && presetPassword.length) ? presetPassword : null;
    if (!pwd) {
      pwd = prompt('Buat password untuk akun Anda (minimal 6 karakter).\nIni password yang dipakai untuk login di perangkat mana pun:');
      if (pwd === null) { done(false, 'Dibatalkan.'); return; }
      if (pwd.length < 6) { done(false, 'Password minimal 6 karakter.'); return; }
      var again = prompt('Ulangi password:');
      if (again === null || again !== pwd) { done(false, 'Konfirmasi password tidak cocok.'); return; }
    }

    var res = null;
    try {
      res = await window.SupabaseSync.claimAccount(
        code, username, pwd, getDeviceId(), navigator.userAgent || '',
        fullname, madrasah, kabupaten,
        (role && role !== 'trial') ? role : null
      );
    } catch (e) { res = null; }

    if (res && res.ok) {
      var acc = res.account || {};
      localStorage.setItem(KEY_USER_MADRASAH, acc.madrasah || madrasah);
      localStorage.setItem(KEY_USER_KABUPATEN, acc.kabupaten || kabupaten);
      if (acc.role) localStorage.setItem(KEY_USER_ROLE, acc.role);
      if (acc.nama) localStorage.setItem(KEY_USER_FULLNAME, acc.nama);
      localStorage.setItem(KEY_ACCOUNT_VERIFIED, String(Date.now()));
      done(true, 'Berhasil! Akun Anda sudah di server. Sekarang bisa login dari perangkat mana pun.');
      return;
    }

    var st = (res && res.status) || '';
    var msg = (res && res.message) || '';
    if (st === 'ALREADY_USED') {
      localStorage.setItem(KEY_ACCOUNT_VERIFIED, String(Date.now()));
      done(true, 'Akun Anda sudah ada di server. Silakan login seperti biasa (username: ' + username + ').');
    } else if (st === 'DEVICE_MISMATCH') {
      done(false, 'Kode ini terdaftar di perangkat lain. Pengubahan hanya bisa dilakukan dari perangkat yang dulu dipakai aktivasi, atau minta Admin membuatkan akun baru.');
    } else if (st === 'USERNAME_TAKEN') {
      done(false, msg || 'Username sudah dipakai. Silakan minta Admin menggantinya.');
    } else if (st === 'REVOKED') {
      done(false, 'Kode aktivasi sudah dicabut Admin.');
    } else if (st === 'INVALID_CODE') {
      done(false, 'Kode aktivasi lama tidak ditemukan di server.');
    } else {
      done(false, msg || 'Gagal. Periksa koneksi internet lalu coba lagi.');
    }
  }

  // Settings view for PIN
  function viewPengaturanPIN(view) {
    var isSet = isPinSet();
    var info = getUserInfo();
    view.innerHTML = '\
    <div class="d-flex justify-content-between align-items-center mb-3 flex-wrap gap-2">\
      <h4 class="mb-0"><i class="bi bi-shield-lock"></i> Pengaturan Akun & PIN</h4>\
    </div>\
    <div class="row g-3">\
      <div class="col-lg-6">\
        <div class="card h-100">\
          <div class="card-header"><i class="bi bi-person-badge"></i> Profil Pengguna</div>\
          <div class="card-body">\
            <table class="table table-sm table-borderless">\
              <tr><td><strong>Nama Lengkap:</strong></td><td>' + escapeHtml(info.fullname) + '</td></tr>\
              <tr><td><strong>Peran (Role):</strong></td><td><span class="badge bg-primary text-uppercase">' + escapeHtml(info.role) + '</span></td></tr>\
              <tr><td><strong>Madrasah:</strong></td><td>' + escapeHtml(info.madrasah) + '</td></tr>\
              <tr><td><strong>Kabupaten:</strong></td><td>' + escapeHtml(info.kabupaten) + '</td></tr>\
              <tr><td><strong>Device ID:</strong></td><td><code class="small">' + escapeHtml(info.deviceId) + '</code></td></tr>\
              <tr><td><strong>Kode Aktivasi:</strong></td><td><code class="small">' + escapeHtml(localStorage.getItem(KEY_ACTIVATION_CODE) || '-') + '</code></td></tr>\
            </table>\
          </div>\
        </div>\
      </div>\
      <div class="col-lg-6">\
        <div class="card h-100">\
          <div class="card-header"><i class="bi bi-gear"></i> Keamanan PIN</div>\
          <div class="card-body">\
            <p class="mb-2"><strong>PIN aktif:</strong> ' + (isSet ? '<span class="text-success">Ya, PIN terpasang.</span>' : '<span class="text-muted">Belum diatur.</span>') + '</p>\
            <p class="small text-muted mb-3">' + (isSet
              ? 'Aplikasi terkunci saat dibuka di tab baru.'
              : 'Aktifkan PIN for pengamanan ekstra.') + '</p>\
            ' + (isSet ? '\
              <button id="btn-change-pin" class="btn btn-sm btn-primary w-100 mb-2"><i class="bi bi-key"></i> Ganti PIN</button>\
              <button id="btn-remove-pin" class="btn btn-sm btn-outline-danger w-100"><i class="bi bi-shield-slash"></i> Hapus PIN</button>\
            ' : '\
              <button id="btn-set-pin" class="btn btn-sm btn-success w-100"><i class="bi bi-shield-plus"></i> Aktifkan PIN</button>\
            ') + '\
          </div>\
        </div>\
      </div>\
      <div class="col-12">\
        <div class="card" id="card-migrasi-akun">\
          <div class="card-header"><i class="bi bi-arrow-repeat"></i> Ubah Aktivasi Lama menjadi Akun Server</div>\
          <div class="card-body">\
            <p class="small mb-2">Kalau Anda dulu aktivasi saat sistem masih <b>1 kode = 1 perangkat</b>, akun Anda baru tersimpan di perangkat ini. Ubah sekali di sini (di perangkat ini) supaya bisa login dari HP/laptop lain.</p>\
            <div id="migrate-status" class="small mb-2 text-muted"></div>\
            <button id="btn-migrate-account" class="btn btn-sm btn-warning"><i class="bi bi-arrow-repeat"></i> Ubah jadi Akun Server</button>\
          </div>\
        </div>\
      </div>\
    </div>\
    <div class="alert alert-warning mt-3 small">\
      <i class="bi bi-exclamation-triangle"></i> <strong>Penting:</strong> Tidak ada cara recovery PIN.\
      Jika lupa PIN, harus reset data. Selalu lakukan backup berkala.\
    </div>';

    // Kartu migrasi hanya relevan untuk akun lama yang belum tersimpan di server.
    var cardMig = document.getElementById('card-migrasi-akun');
    if (cardMig && !legacyNeedsMigration()) {
      cardMig.style.display = 'none';
    }

    // Tombol migrasi akun lama → akun server (hanya untuk perangkat yang dulu aktivasi)
    var btnMigrate = document.getElementById('btn-migrate-account');
    if (btnMigrate) {
      var migStatus = document.getElementById('migrate-status');
      btnMigrate.addEventListener('click', function () {
        migStatus.style.color = '#1e40af';
        migStatus.textContent = 'Mengubah...';
        btnMigrate.disabled = true;
        claimLegacyAccount(function (ok, msg) {
          btnMigrate.disabled = false;
          if (ok) {
            migStatus.style.color = '#14304f';
            migStatus.textContent = msg || 'Berhasil. Akun Anda sekarang bisa dipakai di perangkat mana pun.';
          } else {
            migStatus.style.color = '#c0392b';
            migStatus.textContent = msg || 'Gagal mengubah akun.';
          }
        });
      });
    }

    if (isSet) {
      document.getElementById('btn-change-pin').addEventListener('click', async function () {
        var old = prompt('Masukkan PIN saat ini untuk verifikasi:');
        if (!old) return;
        var ok = await verifyPin(old.trim());
        if (!ok) { alert('PIN saat ini salah.'); return; }
        var ok2 = await promptInitialPinSetup();
        if (ok2) alert('PIN berhasil diganti.');
      });
      document.getElementById('btn-remove-pin').addEventListener('click', async function () {
        var old = prompt('Masukkan PIN saat ini untuk verifikasi:');
        if (!old) return;
        var ok = await verifyPin(old.trim());
        if (!ok) { alert('PIN salah.'); return; }
        if (!confirm('Hapus PIN?')) return;
        clearPin();
        alert('PIN dihapus.');
        if (typeof window.render === 'function') window.render();
      });
    } else {
      document.getElementById('btn-set-pin').addEventListener('click', async function () {
        var ok = await promptInitialPinSetup();
        if (ok) {
          alert('PIN berhasil diaktifkan.');
          if (typeof window.render === 'function') window.render();
        }
      });
    }
  }

  // --- ADMIN LOGIN via server (Cloudflare Worker) ---
  // Admin login MURNI lewat server. Worker mengembalikan session token.
  // Tidak ada fallback credential default di client.
  async function adminLogin(username, password) {
    if (!window.SupabaseSync || !window.SupabaseSync.hasConfig()) {
      return { ok: false, message: 'Username/password salah.' };
    }
    return window.SupabaseSync.adminLogin(username, password);
  }

  function adminLogout() {
    localStorage.removeItem(KEY_ADMIN_LOGGED_IN);
    localStorage.removeItem(KEY_ADMIN_USERNAME);
    localStorage.removeItem(KEY_ADMIN_NAMA);
    // Bersihkan sisa cache login offline lama (legacy)
    localStorage.removeItem(KEY_LOCAL_ADMIN_HASH);
    localStorage.removeItem(KEY_LOCAL_ADMIN_USER);
    // Hapus juga user session yang disinkron saat login admin
    localStorage.removeItem(KEY_USER_ROLE);
    localStorage.removeItem(KEY_USER_USERNAME);
    localStorage.removeItem(KEY_USER_FULLNAME);
    localStorage.removeItem(KEY_LOGGED_IN);
    if (window.SupabaseSync && window.SupabaseSync.adminLogout) {
      window.SupabaseSync.adminLogout(); // hapus session token juga
    }
  }

  function clearTrial() {
    localStorage.removeItem(KEY_TRIAL_START);
    localStorage.removeItem(KEY_TRIAL_MODE);
    localStorage.removeItem(KEY_USER_ROLE);
    localStorage.removeItem(KEY_USER_USERNAME);
    localStorage.removeItem(KEY_USER_PASSWORD_HASH);
    localStorage.removeItem(KEY_USER_FULLNAME);
    localStorage.removeItem(KEY_ACTIVATED);
    localStorage.removeItem(KEY_LOGGED_IN);
  }

  // --- INITIALIZATION ---
  async function init() {
    // 0. Bypass aktivasi kalau admin akses #/kelola-aktivasi (chicken-and-egg fix).
    // Cek lewat sessionStorage juga, karena entry index.html ber-hash '#/' sehingga
    // hash asli belum kebaca saat init() jalan.
    var hash = window.location.hash || '';
    var intended = '';
    try { intended = sessionStorage.getItem('pkg_intended_route') || ''; } catch (e) {}
    var isAdminRoute = hash.indexOf('kelola-aktivasi') >= 0 || intended.indexOf('kelola-aktivasi') >= 0;
    if (isAdminRoute) {
      // Skip aktivasi, biarkan app.js render halaman kelola-aktivasi
      var o = document.getElementById('pkg-auth-overlay');
      if (o) o.remove();
      return;
    }

    // 0a. Kalau diminta ke halaman aktivasi (dari link 'Buat Akun Baru')
    var forceActivation = localStorage.getItem('pkg_v1_force_activation') === 'true';
    if (forceActivation) {
      localStorage.removeItem('pkg_v1_force_activation');
      renderActivationScreen();
      return new Promise(function () {});
    }

    // 0t. Trial mode check — jika trial sudah expired, bersihkan & paksa aktivasi
    var _isTrialUser = localStorage.getItem(KEY_USER_ROLE) === 'trial';
    if (_isTrialUser && isTrialExpired()) {
      localStorage.removeItem(KEY_ACTIVATED);
      localStorage.removeItem(KEY_USER_ROLE);
      localStorage.removeItem(KEY_USER_USERNAME);
      localStorage.removeItem(KEY_USER_PASSWORD_HASH);
      localStorage.removeItem(KEY_USER_FULLNAME);
      localStorage.removeItem(KEY_USER_MADRASAH);
      localStorage.removeItem(KEY_USER_KABUPATEN);
      localStorage.removeItem(KEY_LOGGED_IN);
      sessionStorage.setItem('pkg_trial_just_expired', '1');
      renderActivationScreen();
      return new Promise(function () {});
    }

    // 0b. Kalau sudah punya akun terdaftar tapi belum aktivasi di device ini → langsung ke login
    var hasAccount = localStorage.getItem(KEY_USER_USERNAME);
    var skipActivation = localStorage.getItem('pkg_v1_skip_activation') === 'true';
    if (skipActivation || hasAccount) {
      localStorage.removeItem('pkg_v1_skip_activation');
      if (!isLoggedIn()) {
        // Trial user masih aktif → auto-login (tanpa input username/password)
        if (_isTrialUser && !isTrialExpired()) {
          localStorage.setItem(KEY_LOGGED_IN, 'true');
        } else {
          renderLoginScreen();
          return new Promise(function () {});
        }
      }
    }

    // 1. Cek Aktivasi
    if (!isActivated()) {
      renderActivationScreen();
      return new Promise(function () {});
    }

    // 2. Cek Login
    if (!isLoggedIn()) {
      renderLoginScreen();
      return new Promise(function () {});
    }

    // 3. Cek PIN Lock
    if (isPinSet() && !isUnlocked()) {
      renderLockScreen();
      return new Promise(function (resolve) {
        var check = setInterval(function () {
          if (isUnlocked() || !isPinSet()) {
            clearInterval(check);
            resolve();
          }
        }, 200);
      });
    }

    // Lolos semua gate
    var overlay = document.getElementById('pkg-auth-overlay');
    if (overlay) overlay.remove();
  }

  function logout() {
    // Kirim dulu sisa data yang belum tersimpan ke server (best effort, tidak menunggu)
    try { if (window.PKGSync) window.PKGSync.flush(); } catch (e) {}
    // Kalau trial user, hapus state trial supaya tidak auto-login ulang
    if (isTrial()) {
      if (!confirm('Keluar dari mode Trial?\n\nAnda akan kembali ke halaman aktivasi.\nData PKG yang sudah diinput tetap tersimpan di browser.')) return;
      clearTrial();
      location.hash = '#/';
      location.reload();
      return;
    }
    // Logout navbar harus mengakhiri KEDUA sesi: akun biasa dan admin.
    // Sesi admin yang tertinggal membuat Kelola Aktivasi tetap terbuka setelah reload.
    adminLogout();
    localStorage.removeItem(KEY_ACCOUNT_VERIFIED);
    // Token sesi akun ikut dicabut agar tidak bisa dipakai setelah logout
    try { if (window.SupabaseSync && window.SupabaseSync.logoutAccount) window.SupabaseSync.logoutAccount(); } catch (e) {}
    lock();
    // Jangan kembali ke rute admin yang melewati gate login saat init().
    try { sessionStorage.removeItem('pkg_intended_route'); } catch (e) {}
    location.hash = '#/';
    location.reload();
  }

  // Expose ke global
  window.PKGAuth = {
    setPin: setPin,
    verifyPin: verifyPin,
    isPinSet: isPinSet,
    clearPin: clearPin,
    isUnlocked: isUnlocked,
    unlock: unlock,
    lock: lock,
    init: init,
    logout: logout,
    isActivated: isActivated,
    isLoggedIn: isLoggedIn,
    getUserInfo: getUserInfo,
    viewPengaturanPIN: viewPengaturanPIN,
    escapeHtml: escapeHtml,
    getDeviceId: getDeviceId,
    validateCodeFormat: validateCodeFormat,
    // Trial
    isTrial: isTrial,
    getTrialDaysLeft: getTrialDaysLeft,
    isTrialExpired: isTrialExpired,
    startTrial: startTrial,
    clearTrial: clearTrial,
    // Admin
    isAdminLoggedIn: isAdminLoggedIn,
    getAdminInfo: getAdminInfo,
    adminLogin: adminLogin,
    adminLogout: adminLogout,
  };

  // Auto boot sequence
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
