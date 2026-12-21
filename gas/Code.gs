// ================================================================
//  WOK Lampung Barat / Way Kanan – Dashboard API (Google Apps Script)
//  Sheet : "Monitoring Daily HH LPG"
//  Deploy: Extensions → Apps Script → Deploy → New deployment
//          Type      : Web App
//          Execute as: Me
//          Who can access: Anyone
// ================================================================

const CONFIG = {
  SHEET_ID: '1IhU91CyYKQRDLysUYgpPn258ieoADixO30Cl5YS3YeM',
  // TOKEN bersama dihapus (13 Nov 2026) — endpoint data kini memakai session login
  TIMEZONE: 'Asia/Jakarta',
  TOKEN_TTL_MS: 24 * 60 * 60 * 1000,  // 24 jam
};

// ── Index kolom dalam range CE2:DT (0-based dari CE=0) ──────────
// Periode 'YYYY-MM' diambil dari kolom Tanggal yyyymmdd (DH/DI/DJ),
// bukan dari kolom Bulan CK/CN/CQ yang tidak berisi tahun.
const IDX_DATE_IO = 29; // DH
const IDX_DATE_RE = 30; // DI
const IDX_DATE_PS = 31; // DJ

function ymdToPeriod(v) {
  const s = (v === null || v === undefined) ? '' : v.toString().trim();
  return /^20\d{2}(0[1-9]|1[0-2])\d{2}$/.test(s) ? s.slice(0, 4) + '-' + s.slice(4, 6) : '';
}
// 'YYYY-MM' apa adanya; angka bulan lama ('11') → tahun berjalan
function normPeriod(b) {
  const s = (b || '').toString().trim();
  if (/^\d{4}-\d{2}$/.test(s)) return s;
  if (/^\d{1,2}$/.test(s)) return Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy') + '-' + ('0' + s).slice(-2);
  return '';
}
function prevPeriod(p) {
  const y = parseInt(p.slice(0, 4), 10), m = parseInt(p.slice(5, 7), 10);
  return m === 1 ? (y - 1) + '-12' : y + '-' + ('0' + (m - 1)).slice(-2);
}

// ── Cluster / Wilayah config ──────────────────────────────────
const WILAYAH = {
  'Lampung Barat': {
    kabupaten: ['LAMPUNG BARAT', 'TANGGAMUS', 'PESISIR BARAT'],
  },
  'Way Kanan': {
    kabupaten: ['LAMPUNG UTARA', 'WAY KANAN'],
  },
};

// ── Users sheet columns (0-based) ────────────────────────────
// A=0: username, B=1: password_hash, C=2: role, D=3: status,
// E=4: nama, F=5: tanggal_daftar, G=6: session_token, H=7: token_expiry
const U = { USERNAME:0, HASH:1, ROLE:2, STATUS:3, NAMA:4, TGL_DAFTAR:5, TOKEN:6, EXPIRY:7 };
const USERS_SHEET = 'Users';

// ── Cache TTL (detik) ─────────────────────────────────────────
const CACHE_TTL_DATA    = 600;   // 10 menit – bulan_ini & update_sf
const CACHE_TTL_BULAN   = 3600;  // 1 jam    – list_bulan
const CACHE_CHUNK_SIZE  = 85000; // 85KB per chunk (GAS limit 100KB/entry)

// ================================================================
//  CHUNKED CACHE HELPERS – untuk data > 90KB
// ================================================================
function cachePutChunked(cache, key, dataObj, ttl) {
  try {
    const serialized = JSON.stringify(dataObj);
    const total = Math.ceil(serialized.length / CACHE_CHUNK_SIZE);
    // Simpan metadata dulu
    cache.put(key + '__meta', JSON.stringify({ chunks: total }), ttl);
    // Simpan tiap chunk
    for (let i = 0; i < total; i++) {
      const chunk = serialized.substring(i * CACHE_CHUNK_SIZE, (i + 1) * CACHE_CHUNK_SIZE);
      cache.put(key + '__c' + i, chunk, ttl);
    }
    return true;
  } catch(e) {
    return false;
  }
}

function cacheGetChunked(cache, key) {
  try {
    const metaStr = cache.get(key + '__meta');
    if (!metaStr) return null;
    const meta = JSON.parse(metaStr);
    // Batch get semua chunk sekaligus (lebih cepat dari get satu per satu)
    const keys = [];
    for (let i = 0; i < meta.chunks; i++) keys.push(key + '__c' + i);
    const chunks = cache.getAll(keys);
    let serialized = '';
    for (let i = 0; i < meta.chunks; i++) {
      const chunk = chunks[key + '__c' + i];
      if (chunk === null || chunk === undefined) return null;
      serialized += chunk;
    }
    return JSON.parse(serialized);
  } catch(e) {
    return null;
  }
}

// ================================================================
//  Entry Point GET
// ================================================================
function doGet(e) {
  const params = e && e.parameter ? e.parameter : {};
  const type   = (params.type || '').toLowerCase();

  // ── Auth endpoints tidak butuh CONFIG.TOKEN ───────────────
  const AUTH_TYPES = ['auth_login','auth_register','auth_verify',
                      'auth_change_password','auth_pending_users',
                      'auth_approve','auth_logout'];


  // ── DJP endpoints – pakai session_token (bukan CONFIG.TOKEN) ──
  const DJP_TYPES = ['djp_users','djp_plan_save','djp_plan_get',
                     'djp_plan_delete','djp_realisasi_upload','djp_daily',
                     'djp_odp_list','djp_plan_history','djp_hp_plan_save','djp_hp_real_save',
                     'djp_vk_get','djp_vk_save','djp_vk_status'];
  if (DJP_TYPES.indexOf(type) !== -1) {
    try {
      // Unpack payload JSON (frontend kirim data besar via ?payload=JSON)
      let djpParams = params;
      if (params.payload) {
        try {
          const unpacked = JSON.parse(decodeURIComponent(params.payload));
          djpParams = Object.assign({}, params, unpacked);
          // rows di dalam payload adalah array — langsung jadikan string JSON lagi
          if (Array.isArray(djpParams.rows)) {
            djpParams.rows = JSON.stringify(djpParams.rows);
          }
        } catch(e) {}
      }
      return jsonOut(handleDJP(type, djpParams));
    } catch(err) {
      return jsonOut({ ok:false, error: err.message });
    }
  }
  if (AUTH_TYPES.indexOf(type) !== -1) {
    try {
      return jsonOut(handleAuth(type, params));
    } catch(err) {
      return jsonOut({ ok:false, error: err.message });
    }
  }

  // ── Data endpoints: wajib session login yang valid ───────────
  // Token bersama lama tidak lagi diterima: nilainya tertulis di kode
  // halaman & repo publik, jadi siapa pun bisa memakainya.
  if (type !== 'ping') {
    const sess = verifyToken((params.session_token || '').toString().trim());
    if (!sess.ok) return jsonOut({ ok:false, error:'Unauthorized' });
  }

  try {
    // periode 'YYYY-MM' (baru) atau angka bulan (lama)
    const bulan = normPeriod(params.periode || params.bulan || '');
    let data;

    switch (type) {
      case 'bulan_ini':
        data = getRawSheetCached('Bulan_Ini', 'CE2:DT', bulan);
        break;
      case 'list_bulan':
        data = getListBulanCached();
        break;
      case 'update_sf':
        data = getRawSheetCached('Update SF', 'A2:AI', '');
        break;
      case 'wilayah':
        data = { ok:true, wilayah: WILAYAH };
        break;
      case 'ping':
        data = { ok:true, message:'pong', updatedAt: new Date().toISOString() };
        break;
      // ── BARU: Gabungkan 3 request jadi 1 ─────────────────
      case 'all':
        data = getAllData(bulan);
        break;
      case 'target':
        data = getTargetData(bulan);
        break;
      case 'deepdive_odp':
        data = getDeepdiveOdp(bulan);
        break;
      default:
        data = { ok:false, error:'Unknown type. Use: bulan_ini | list_bulan | update_sf | wilayah | ping | all' };
    }

    return jsonOut(data);
  } catch (err) {
    return jsonOut({ ok:false, error: err.message });
  }
}

// ================================================================
//  BARU: Combined endpoint – kembalikan semua data dalam 1 request
//  Parameter: bulan (bulan aktif, misal "8" untuk Agustus)
// ================================================================
function getAllData(bulan) {
  // Hitung bulan lalu
  const bulanLalu = bulan ? prevPeriod(bulan) : '';   // Jan 2027 → Des 2026

  // Ambil semua data (masing-masing sudah pakai cache)
  const bulanIni  = getRawSheetCached('Bulan_Ini', 'CE2:DT', bulan);
  const bulanPrev = bulanLalu ? getRawSheetCached('Bulan_Ini', 'CE2:DT', bulanLalu) : { ok:true, data:[], rows:0 };
  const updateSf  = getRawSheetCached('Update SF', 'A2:AI', '');
  const listBulan = getListBulanCached();

  const target = getTargetData(bulan);

  return {
    ok:        true,
    bulan:     bulan,
    bulanLalu: bulanLalu,
    bulanIni:  bulanIni,
    bulanPrev: bulanPrev,
    updateSf:  updateSf,
    listBulan: listBulan,
    target:    target,
    updatedAt: new Date().toISOString(),
  };
}

// ================================================================
//  TARGET – baca sheet "Target" (Kabupaten | PS)
// ================================================================
// Target per kabupaten. Kolom: KABUPATEN | PS | BULAN | IO.
// BULAN kosong = default semua bulan; BULAN terisi menimpa default untuk bulan itu. IO kosong → PS × 1,44.
function targetBulanKey_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, CONFIG.TIMEZONE, 'yyyy-MM');
  var s = (v || '').toString().trim(); if (!s) return '';
  var m;
  if ((m = s.match(/^(\d{4})[-\/.]?(\d{1,2})$/))) return m[1] + '-' + ('0' + m[2]).slice(-2);
  if ((m = s.match(/^(\d{1,2})[-\/.](\d{4})$/))) return m[2] + '-' + ('0' + m[1]).slice(-2);
  if ((m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/))) return m[3] + '-' + ('0' + m[1]).slice(-2);
  return 'TIDAK-DIKENAL';
}
function getTargetData(bulanParam) {
  var bulan = normPeriod(bulanParam);
  var ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  var ws = ss.getSheetByName('Target');
  if (!ws) return { ok:false, error:'Sheet "Target" tidak ditemukan.' };
  var values = ws.getDataRange().getValues().slice(1);
  var def = {}, bln = {};
  for (var i = 0; i < values.length; i++) {
    var kab = (values[i][0] || '').toString().trim().toUpperCase(); if (!kab) continue;
    var ps = parseFloat(values[i][1]) || 0, io = parseFloat(values[i][3]) || 0;
    var t = { ps: ps, re: Math.round(ps * 1.2), io: io > 0 ? Math.round(io) : Math.round(ps * 1.44) };
    var k = targetBulanKey_(values[i][2]);
    if (!k) def[kab] = t; else if (k === bulan) bln[kab] = t;
  }
  var targets = {}; for (var a in def) targets[a] = def[a]; for (var b in bln) targets[b] = bln[b];
  return { ok:true, bulan: bulan, targets: targets, khususBulan: Object.keys(bln), updatedAt: new Date().toISOString() };
}

// ================================================================
//  getDeepdiveOdp – penetrasi penjualan PS per Kec/Desa
//  Range CE2:DV — DU(42)=Kec, DV(43)=Desa, CQ(12)=bulan PS
// ================================================================
function getDeepdiveOdp(bulan) {
  const cache    = CacheService.getScriptCache();
  const cacheKey = 'deepdive_odp_v2_' + (bulan || 'all');
  try {
    const cached = cache.get(cacheKey);
    if (cached) return JSON.parse(cached);
  } catch(e) {}

  try {
    const ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
    const ws = ss.getSheetByName('Bulan_Ini');
    if (!ws) return { ok:false, error:'Sheet "Bulan_Ini" tidak ditemukan.' };

    // Range diperlebar ke DV agar dapat kolom Kec(DU) & Desa(DV)
    const lastRow = ws.getLastRow();
    if (lastRow < 2) return { ok:true, data:[], bulan };

    // Ambil CE2:DV (CE=col 83, DV=col 126 → 44 kolom)
    const range  = ws.getRange(2, 83, lastRow - 1, 44);
    const values = range.getValues();

    // Index 0-based dari CE:
    // IDX_DATE_PS = 31 (DJ, yyyymmdd), IDX_KEC = 42 (DU), IDX_DESA = 43 (DV)
    const IDX_KEC  = 42;
    const IDX_DESA = 43;

    const map = {}; // key = "kec||desa"
    for (let i = 0; i < values.length; i++) {
      const row    = values[i];
      const pPS = ymdToPeriod(row[IDX_DATE_PS]);  // DJ yyyymmdd
      if (!pPS) continue;                         // baris belum PS
      if (bulan && pPS !== bulan) continue;       // filter periode

      const kec  = (row[IDX_KEC]  || '').toString().trim();
      const desa = (row[IDX_DESA] || '').toString().trim();
      if (!kec && !desa) continue;

      const key = kec + '||' + desa;
      map[key] = (map[key] || 0) + 1;
    }

    const data = Object.entries(map).map(([key, ps]) => {
      const [kec, desa] = key.split('||');
      return { kec, desa, ps };
    });

    const result = { ok:true, bulan, data, updatedAt: new Date().toISOString() };
    try { cache.put(cacheKey, JSON.stringify(result), 300); } catch(e) {}
    return result;

  } catch(e) {
    return { ok:false, error:'getDeepdiveOdp: ' + e.message };
  }
}

// ================================================================
//  BARU: Warmup – mencegah cold start + pre-cache data terbaru
//  Pasang time-based trigger setiap 5 menit via setupWarmupTrigger()
// ================================================================
function warmupSelf() {
  try {
    const cache  = CacheService.getScriptCache();
    const now    = new Date();
    const bulanNow  = Utilities.formatDate(now, CONFIG.TIMEZONE, 'yyyy-MM');   // periode berjalan
    const bulanPrev = prevPeriod(bulanNow);

    // Pre-cache bulan aktif jika belum ada
    const keyNow = 'sheet_Bulan_Ini_' + bulanNow;
    if (!cacheGetChunked(cache, keyNow)) {
      const d = getRawSheet('Bulan_Ini', 'CE2:DT', bulanNow);
      if (d.ok) cachePutChunked(cache, keyNow, d, CACHE_TTL_DATA);
      Logger.log('Pre-cache bulan ' + bulanNow + ': ' + (d.rows||0) + ' baris');
    } else {
      Logger.log('Cache bulan ' + bulanNow + ' masih valid');
    }

    // Pre-cache bulan lalu jika belum ada
    const keyPrev = 'sheet_Bulan_Ini_' + bulanPrev;
    if (!cacheGetChunked(cache, keyPrev)) {
      const d = getRawSheet('Bulan_Ini', 'CE2:DT', bulanPrev);
      if (d.ok) cachePutChunked(cache, keyPrev, d, CACHE_TTL_DATA);
      Logger.log('Pre-cache bulan lalu ' + bulanPrev + ': ' + (d.rows||0) + ' baris');
    }

    // Pre-cache Update SF jika belum ada
    const keySf = 'sheet_Update_SF_all';
    if (!cacheGetChunked(cache, keySf)) {
      const d = getRawSheet('Update SF', 'A2:AI', '');
      if (d.ok) cachePutChunked(cache, keySf, d, CACHE_TTL_DATA);
      Logger.log('Pre-cache Update SF: ' + (d.rows||0) + ' baris');
    }

    // Pre-cache list_bulan jika belum ada
    if (!cache.get('list_bulan_v2')) {
      const d = getListBulan();
      if (d.ok) cache.put('list_bulan_v2', JSON.stringify(d), CACHE_TTL_BULAN);
    }

    Logger.log('Warmup selesai: ' + new Date().toISOString());
  } catch(e) {
    Logger.log('Warmup error: ' + e.message);
  }
}

// Jalankan fungsi ini SEKALI dari Editor GAS untuk memasang trigger warmup
// Extensions → Apps Script → Run → setupWarmupTrigger
function setupWarmupTrigger() {
  // Hapus trigger warmup lama jika ada
  const triggers = ScriptApp.getProjectTriggers();
  for (let i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'warmupSelf') {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  // Pasang trigger baru setiap 5 menit
  ScriptApp.newTrigger('warmupSelf')
    .timeBased()
    .everyMinutes(5)
    .create();
  Logger.log('Warmup trigger terpasang: setiap 5 menit');
}

// Hapus trigger warmup (jalankan jika ingin menonaktifkan)
function removeWarmupTrigger() {
  const triggers = ScriptApp.getProjectTriggers();
  let removed = 0;
  for (let i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'warmupSelf') {
      ScriptApp.deleteTrigger(triggers[i]);
      removed++;
    }
  }
  Logger.log('Trigger warmup dihapus: ' + removed + ' trigger');
}

// ================================================================
//  AUTH HANDLERS
// ================================================================
function handleAuth(type, params) {
  switch(type) {

    // ── Login: username + password_hash (SHA-256 dari client) ──
    case 'auth_login': {
      const username = (params.username||'').trim().toLowerCase();
      const hash     = (params.hash||'').trim();
      if (!username || !hash) return { ok:false, error:'Username dan password wajib diisi.' };

      const row = findUser(username);
      if (!row) return { ok:false, error:'Username tidak ditemukan.' };
      if (row[U.HASH] !== hash) return { ok:false, error:'Password salah.' };
      if (row[U.STATUS] === 'pending') return { ok:false, error:'Akun kamu belum disetujui admin. Silakan tunggu.' };
      if (row[U.STATUS] === 'rejected') return { ok:false, error:'Akun kamu ditolak oleh admin.' };
      if (row[U.STATUS] !== 'active') return { ok:false, error:'Status akun tidak valid.' };

      const token  = Utilities.getUuid();
      const expiry = Date.now() + CONFIG.TOKEN_TTL_MS;
      updateUserField(username, U.TOKEN,  token);
      updateUserField(username, U.EXPIRY, expiry.toString());

      return {
        ok:    true,
        token: token,
        user:  { username: username, nama: row[U.NAMA], role: row[U.ROLE] },
      };
    }

    // ── Register: username + hash + nama ──────────────────────
    case 'auth_register': {
      const username = (params.username||'').trim().toLowerCase();
      const hash     = (params.hash||'').trim();
      const nama     = (params.nama||'').trim();
      if (!username || !hash || !nama) return { ok:false, error:'Username, password, dan nama wajib diisi.' };
      if (!/^[a-z0-9_]{3,20}$/.test(username)) return { ok:false, error:'Username hanya huruf kecil, angka, underscore (3-20 karakter).' };

      if (findUser(username)) return { ok:false, error:'Username sudah dipakai.' };

      const ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
      const ws = ss.getSheetByName(USERS_SHEET);
      if (!ws) return { ok:false, error:'Sheet Users tidak ditemukan.' };

      const tgl = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd');
      ws.appendRow([username, hash, 'user', 'pending', nama, tgl, '', '']);

      return { ok:true, message:'Pendaftaran berhasil. Tunggu persetujuan admin.' };
    }

    // ── Verify session token ───────────────────────────────────
    case 'auth_verify': {
      const token = (params.session_token||'').trim();
      if (!token) return { ok:false, error:'Token tidak ada.' };
      const result = verifyToken(token);
      return result;
    }

    // ── Logout: hapus token ────────────────────────────────────
    case 'auth_logout': {
      const token = (params.session_token||'').trim();
      if (!token) return { ok:true };
      const row = findUserByToken(token);
      if (row) {
        updateUserField(row[U.USERNAME], U.TOKEN,  '');
        updateUserField(row[U.USERNAME], U.EXPIRY, '');
      }
      dropSessionCache(token);   // SEC-07: sesi langsung berakhir, bukan 5 menit kemudian
      return { ok:true };
    }

    // ── Change password ────────────────────────────────────────
    case 'auth_change_password': {
      const token   = (params.session_token||'').trim();
      const oldHash = (params.old_hash||'').trim();
      const newHash = (params.new_hash||'').trim();
      if (!token || !oldHash || !newHash) return { ok:false, error:'Parameter tidak lengkap.' };

      const verified = verifyToken(token);
      if (!verified.ok) return verified;

      const row = findUser(verified.user.username);
      if (!row) return { ok:false, error:'User tidak ditemukan.' };
      if (row[U.HASH] !== oldHash) return { ok:false, error:'Password lama salah.' };

      updateUserField(verified.user.username, U.HASH, newHash);
      // SEC-07: ganti password = semua sesi lama berakhir, user login ulang
      dropSessionCache(token);
      updateUserField(verified.user.username, U.TOKEN,  '');
      updateUserField(verified.user.username, U.EXPIRY, '');
      return { ok:true, message:'Password berhasil diubah. Silakan login ulang.', relogin:true };
    }

    // ── List pending users (admin only) ───────────────────────
    case 'auth_pending_users': {
      const token = (params.session_token||'').trim();
      const verified = verifyToken(token);
      if (!verified.ok) return verified;
      if (verified.user.role !== 'admin') return { ok:false, error:'Akses ditolak.' };

      const ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
      const ws = ss.getSheetByName(USERS_SHEET);
      if (!ws) return { ok:false, error:'Sheet Users tidak ditemukan.' };

      const rows = ws.getDataRange().getValues().slice(1); // skip header
      const filter  = (params.filter||'pending').trim();   // pending | all
      const result  = rows
        .filter(r => filter === 'all' || r[U.STATUS] === 'pending')
        .map(r => ({
          username:    r[U.USERNAME],
          nama:        r[U.NAMA],
          role:        r[U.ROLE],
          status:      r[U.STATUS],
          tgl_daftar:  r[U.TGL_DAFTAR],
        }));

      return { ok:true, users: result };
    }

    // ── Approve / reject user (admin only) ────────────────────
    case 'auth_approve': {
      const token    = (params.session_token||'').trim();
      const target   = (params.target_username||'').trim().toLowerCase();
      const action   = (params.action||'').trim(); // approve | reject
      const verified = verifyToken(token);
      if (!verified.ok) return verified;
      if (verified.user.role !== 'admin') return { ok:false, error:'Akses ditolak.' };
      if (!target || !action) return { ok:false, error:'target_username dan action wajib.' };
      if (action !== 'approve' && action !== 'reject') return { ok:false, error:'Action harus approve atau reject.' };

      const row = findUser(target);
      if (!row) return { ok:false, error:'User tidak ditemukan.' };

      const newStatus = action === 'approve' ? 'active' : 'rejected';
      updateUserField(target, U.STATUS, newStatus);
      if (newStatus === 'rejected') {
        // SEC-07: user yang ditolak langsung kehilangan sesi aktifnya
        dropSessionCache((row[U.TOKEN] || '').toString());
        updateUserField(target, U.TOKEN,  '');
        updateUserField(target, U.EXPIRY, '');
      }

      return { ok:true, message: 'User ' + target + ' ' + (action === 'approve' ? 'disetujui' : 'ditolak') + '.' };
    }

    default:
      return { ok:false, error:'Auth type tidak dikenal.' };
  }
}

// ── Verifikasi token: cek cache dulu, baru baca sheet ────────
// 30 menit: aman karena logout/reject/ganti password kini menghapus cache (dropSessionCache).
// Cache miss = membuka workbook Monitoring HH yang besar (beberapa detik) → jarang terjadi.
const CACHE_TTL_SESSION = 1800;

function verifyToken(token) {
  const cache    = CacheService.getScriptCache();
  const cacheKey = 'sess_' + token.substring(0, 40); // truncate aman untuk key

  // Cek cache dulu
  try {
    const cached = cache.get(cacheKey);
    if (cached) {
      return JSON.parse(cached); // langsung return tanpa baca sheet
    }
  } catch(e) {}

  // Cache miss → baca Users sheet
  const row = findUserByToken(token);
  if (!row) return { ok:false, error:'Sesi tidak valid. Silakan login ulang.' };

  const expiry = parseInt(row[U.EXPIRY]||0);
  if (Date.now() > expiry) {
    updateUserField(row[U.USERNAME], U.TOKEN,  '');
    updateUserField(row[U.USERNAME], U.EXPIRY, '');
    return { ok:false, error:'Sesi kamu sudah habis. Silakan login ulang.' };
  }

  const result = {
    ok:   true,
    user: { username: row[U.USERNAME], nama: row[U.NAMA], role: row[U.ROLE] },
  };

  // Simpan ke cache 5 menit
  try { cache.put(cacheKey, JSON.stringify(result), CACHE_TTL_SESSION); } catch(e) {}

  return result;
}

// ── Hapus cache verifikasi sesi (dipakai logout/reject/ganti password) ──
function dropSessionCache(token) {
  if (!token) return;
  try { CacheService.getScriptCache().remove('sess_' + token.substring(0, 40)); } catch(e) {}
}

// ── Cari user by username (lowercase) ───────────────────────
function findUser(username) {
  const ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const ws = ss.getSheetByName(USERS_SHEET);
  if (!ws) return null;
  const rows = ws.getDataRange().getValues().slice(1);
  for (let i=0; i<rows.length; i++) {
    if ((rows[i][U.USERNAME]||'').toString().trim().toLowerCase() === username) {
      return rows[i];
    }
  }
  return null;
}

// ── Cari user by session token ───────────────────────────────
function findUserByToken(token) {
  if (!token) return null;
  const ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const ws = ss.getSheetByName(USERS_SHEET);
  if (!ws) return null;
  const rows = ws.getDataRange().getValues().slice(1);
  for (let i=0; i<rows.length; i++) {
    if ((rows[i][U.TOKEN]||'').toString().trim() === token) return rows[i];
  }
  return null;
}

// ── Update satu field user di sheet ─────────────────────────
function updateUserField(username, colIdx, value) {
  const ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const ws = ss.getSheetByName(USERS_SHEET);
  if (!ws) return;
  const rows = ws.getDataRange().getValues();
  for (let i=1; i<rows.length; i++) {
    if ((rows[i][U.USERNAME]||'').toString().trim().toLowerCase() === username) {
      ws.getRange(i+1, colIdx+1).setValue(value);
      return;
    }
  }
}

// ================================================================
//  DATA HANDLERS – dengan CacheService
// ================================================================

// ── BARU: getListBulan dengan cache ─────────────────────────
function getListBulanCached() {
  const cache = CacheService.getScriptCache();
  const cacheKey = 'list_bulan_v2';

  try {
    const cached = cache.get(cacheKey);
    if (cached) {
      const parsed = JSON.parse(cached);
      parsed._fromCache = true;
      return parsed;
    }
  } catch(e) {
    // Cache miss atau parse error, lanjut baca sheet
  }

  const result = getListBulan();

  if (result.ok) {
    try {
      cache.put(cacheKey, JSON.stringify(result), CACHE_TTL_BULAN);
    } catch(e) {
      // Cache put gagal (data terlalu besar dll), tidak masalah
    }
  }

  return result;
}

// ── BARU: getRawSheet dengan chunked cache ───────────────────
function getRawSheetCached(sheetName, range, filterBulan) {
  const cache = CacheService.getScriptCache();
  const cacheKey = 'sheet_' + sheetName.replace(/\s/g,'_') + '_' + (filterBulan||'all');

  // Coba ambil dari chunked cache
  const cached = cacheGetChunked(cache, cacheKey);
  if (cached) {
    cached._fromCache = true;
    return cached;
  }

  // Cache miss → baca dari Sheets
  const result = getRawSheet(sheetName, range, filterBulan);

  // Simpan ke chunked cache (berapapun ukurannya)
  if (result.ok) {
    cachePutChunked(cache, cacheKey, result, CACHE_TTL_DATA);
  }

  return result;
}

// ── getListBulan (tanpa cache) ────────────────────────────────
function getListBulan() {
  const ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const ws = ss.getSheetByName('Bulan_Ini');
  if (!ws) return { ok:false, error:'Sheet "Bulan_Ini" tidak ditemukan.' };

  const values = ws.getRange('DH2:DJ').getValues();   // Tanggal IO/RE/PS yyyymmdd
  const bulanSet = {};
  for (let i=0; i<values.length; i++) {
    for (let k=0; k<3; k++) { const p = ymdToPeriod(values[i][k]); if (p) bulanSet[p] = true; }
  }
  const bulanList = Object.keys(bulanSet).sort();

  return { ok:true, bulan:bulanList, updatedAt: new Date().toISOString() };
}

// ── getRawSheet (tanpa cache) ─────────────────────────────────
function getRawSheet(sheetName, range, filterBulan) {
  const ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const ws = ss.getSheetByName(sheetName);
  if (!ws) return { ok:false, error:'Sheet "'+sheetName+'" tidak ditemukan.' };

  let values;
  try {
    values = ws.getRange(range).getValues();
  } catch(e) {
    return { ok:false, error:'Gagal baca range '+range+': '+e.message };
  }

  const isBulanIni = (sheetName==='Bulan_Ini' && filterBulan!=='');
  const cleaned = [];
  for (let i=0; i<values.length; i++) {
    const row = values[i];
    const hasData = row.some(function(cell){ return cell!==''&&cell!==null&&cell!==undefined; });
    if (!hasData) continue;

    if (isBulanIni) {
      const pIO = ymdToPeriod(row[IDX_DATE_IO]);
      const pRE = ymdToPeriod(row[IDX_DATE_RE]);
      const pPS = ymdToPeriod(row[IDX_DATE_PS]);
      if (pIO!==filterBulan && pRE!==filterBulan && pPS!==filterBulan) continue;
    }

    const cleanRow = row.map(function(cell){
      if (cell instanceof Date) {
        return Utilities.formatDate(cell, CONFIG.TIMEZONE, 'yyyy-MM-dd');
      }
      return cell;
    });
    cleaned.push(cleanRow);
  }

  return {
    ok:        true,
    sheet:     sheetName,
    range:     range,
    bulan:     filterBulan||'all',
    rows:      cleaned.length,
    data:      cleaned,
    updatedAt: new Date().toISOString(),
  };
}

// ── doPost – handle write operations via POST (no redirect, faster) ──
function doPost(e) {
  try {
    var body = {};
    if (e && e.postData && e.postData.contents) {
      body = JSON.parse(e.postData.contents);
    }
    const type = (body.type || '').toLowerCase();
    const DJP_WRITE = ['djp_plan_save','djp_plan_delete','djp_realisasi_upload','djp_hp_plan_save','djp_hp_real_save',
                       'djp_vk_get','djp_vk_save','djp_vk_status'];
    if (DJP_WRITE.indexOf(type) !== -1) {
      // rows array langsung (tidak perlu stringify)
      var djpParams = Object.assign({}, body);
      return jsonOut(handleDJP(type, djpParams));
    }
    return jsonOut({ ok:false, error:'POST type tidak dikenal: ' + type });
  } catch(err) {
    return jsonOut({ ok:false, error:'doPost error: ' + err.message });
  }
}
// ── Helper: output JSON ───────────────────────────────────────
function jsonOut(data) {
  const out = ContentService.createTextOutput(JSON.stringify(data));
  out.setMimeType(ContentService.MimeType.JSON);
  return out;
}
