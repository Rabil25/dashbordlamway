// ================================================================
//  DJP – Daily Journey Plan  (Versi 23)
//  Spreadsheet Monitoring : 1ioPvgGbRZIHb_zP-ushATvz434b3p1LQvGcpn1OxBIQ
//  Sheet DJP_Plan         : TGL|USERNAME_SF|NAMA_SF|ODP|CLUSTER|KAB|KEC|DESA|LAT|LNG|AVAI|DIBUAT_OLEH|DIBUAT_AT|TAHUN
//  Sheet DJP_Realisasi_Baru: TGL|KODE_SF|NAMA_SF|PLAN|KAB|KEC|DESA|JML_ODP|DIKUNJUNGI|TARGET_DJP|SUMBER|UPLOADED_BY|UPLOADED_AT
//  Sheet ODPBot           : (header dinamis) ODP|AVAI|USED|OCC 2|LATITUDE|LONGITUDE|KAB|KEC|DESA|Telkomsel Cluster
//  Spreadsheet Users      : 1IhU91CyYKQRDLysUYgpPn258ieoADixO30Cl5YS3YeM
//  Sheet Update SF        : (header baris 1) col[1]=NAMA, col[2]=CODE/NIK, col[15]=CLUSTER, col[16]=STATUS, col[19]=STO_CODE, col[20]=KAB_U, col[33]=KAB_AH
// ================================================================

const DJP_CONFIG = {
  // Data dashboard (DJP_Plan, DJP_Plan_Homepass, DJP_Realisasi_Baru, DJP_Realisasi_Homepass) di spreadsheet ringan sendiri,
  // supaya simpan tidak menunggu hitung ulang rumus-rumus berat di spreadsheet Monitoring.
  SHEET_ID:     '18jxQHXok1Hd5IXrpB06JzkMEp1gEUevlDq49nTiqrK4',   // KALA RIMBA – Data DJP
  SRC_SHEET_ID: '1ioPvgGbRZIHb_zP-ushATvz434b3p1LQvGcpn1OxBIQ',   // Monitoring lama (Source WPI, ODPBot, Lamway …)
  SHEET_PLAN:   'DJP_Plan',
  SHEET_REAL2:  'DJP_Realisasi_Baru',   // kunjungan nyata: 1 baris = SF × desa × hari
  SHEET_ODP:    'ODPBot',
  SF_SHEET_ID:  '1IhU91CyYKQRDLysUYgpPn258ieoADixO30Cl5YS3YeM',
  SF_SHEET_NAME:'Update SF',
  BATCH_SIZE:   500,
};

// Kolom DJP_Plan (0-based) — TAHUN ditambah di index 13 (kolom N)
const P = {
  TGL:0, USERNAME_SF:1, NAMA_SF:2, ODP:3,
  CLUSTER:4, KAB:5, KEC:6, DESA:7,
  LAT:8, LNG:9, AVAI:10,
  DIBUAT_OLEH:11, DIBUAT_AT:12, TAHUN:13,
};

// ================================================================
//  HELPER BERSAMA
// ================================================================
// Normalisasi tanggal dari Sheets ke 'yyyy-MM-dd' (WIB).
// Sheets otomatis mengubah teks '2026-11-12' menjadi sel bertipe tanggal,
// jadi getValues() bisa mengembalikan Date ATAU string. Semua perbandingan
// tanggal di file ini WAJIB lewat fungsi ini.
// Selisih zona waktu (ms) dihitung SEKALI per eksekusi. Utilities.formatDate lambat (sekitar 1 ms per panggilan),
// sehingga memanggilnya untuk setiap baris DJP_Plan (belasan ribu baris) memakan 10 detik lebih.
let _DJP_TZ_MS = null;
function djpTzMs_() {
  if (_DJP_TZ_MS === null) {
    const z = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'Z');   // mis. +0700
    _DJP_TZ_MS = (z[0] === '-' ? -1 : 1) * (parseInt(z.slice(1, 3), 10) * 60 + parseInt(z.slice(3, 5), 10)) * 60000;
  }
  return _DJP_TZ_MS;
}
function djpNormTgl(val) {
  if (val === null || val === undefined || val === '') return '';
  if (val instanceof Date) return new Date(val.getTime() + djpTzMs_()).toISOString().slice(0, 10);
  return val.toString().trim().slice(0, 10);
}

// Hapus baris DJP_Plan yang cocok dengan kumpulan kunci 'tgl|username_sf'.
// Baris berurutan dihapus per blok (deleteRows) supaya cepat.
// Hanya baris yang cocok yang disentuh; baris lain tidak diubah.
// Hapus baris-baris (nomor baris sheet, urut naik) TANPA menggeser belasan ribu baris di bawahnya:
// lubang diisi dengan baris paling bawah, lalu yang dihapus hanya baris di ujung bawah sheet.
// deleteRows di tengah sheet besar lambat (beberapa detik per panggilan). Urutan baris boleh berubah.
function djpHapusBaris_(ws, hit) {
  if (!hit.length) return 0;
  const last = ws.getLastRow(), k = hit.length, ekor = last - k + 1;
  if (k > 300 || ekor < 2) {                    // banyak baris (mis. bersih-bersih impor) → cara lama per blok
    let end = k - 1;
    while (end >= 0) { let st = end; while (st > 0 && hit[st - 1] === hit[st] - 1) st--; ws.deleteRows(hit[st], end - st + 1); end = st - 1; }
    return k;
  }
  const H = new Set(hit), lubang = hit.filter(r => r < ekor), sumber = [];
  for (let r = ekor; r <= last; r++) if (!H.has(r)) sumber.push(r);
  if (lubang.length) {
    const lebar = ws.getLastColumn();
    const nilai = ws.getRange(ekor, 1, k, lebar).getValues();      // blok ekor dibaca sekali
    const kontigu = lubang.every((r, i) => i === 0 || r === lubang[i - 1] + 1);
    const isi = sumber.map(r => nilai[r - ekor]);
    if (kontigu) ws.getRange(lubang[0], 1, isi.length, lebar).setValues(isi);
    else lubang.forEach((r, i) => ws.getRange(r, 1, 1, lebar).setValues([isi[i]]));
  }
  ws.deleteRows(ekor, k);                        // hapus di ujung bawah: tidak ada baris yang digeser
  return k;
}

function djpDeletePlanRows_(ws, keySet) {
  // cukup baca kolom TGL & USERNAME_SF (A:B), bukan seluruh kolom → jauh lebih cepat
  const last = ws.getLastRow();
  if (last < 2) return 0;
  const values = ws.getRange(2, 1, last - 1, 2).getValues();
  const hit = [];
  for (let i = 0; i < values.length; i++) {
    const key = djpNormTgl(values[i][P.TGL]) + '|' + (values[i][P.USERNAME_SF] || '').toString().trim();
    if (keySet[key]) hit.push(i + 2);                 // nomor baris sheet (1-based, data mulai baris 2)
  }
  return djpHapusBaris_(ws, hit);
}



// Kunjungan nyata dari DJP_Realisasi_Baru untuk tanggal/bulan (prefix 'yyyy-MM-dd' atau 'yyyy-MM')
// → { desa: {'SF|KEC|DESA|tgl': true}, sf: {'SF|tgl': {dik, target}} }
function djpRealBaruRead_(prefix) {
  const U = x => (x || '').toString().trim().toUpperCase();
  const out = { desa: {}, sf: {} };
  const ws = SpreadsheetApp.openById(DJP_CONFIG.SHEET_ID).getSheetByName(DJP_CONFIG.SHEET_REAL2);
  if (!ws || ws.getLastRow() < 2) return out;
  ws.getRange(2, 1, ws.getLastRow() - 1, RB_HEAD.length).getValues().forEach(r => {
    const tgl = djpNormTgl(r[0]); if (!tgl.startsWith(prefix)) return;
    const sf = U(r[1]), dik = +r[8] || 0;
    const k = sf + '|' + tgl; out.sf[k] = { dik: Math.max(dik, (out.sf[k] || {}).dik || 0), target: +r[9] || 0 };
    if (dik > 0 && (r[6] || '').toString().trim()) out.desa[sf + '|' + U(r[5]) + '|' + U(r[6]) + '|' + tgl] = true;
  });
  return out;
}

// ================================================================
//  MAIN HANDLER – dipanggil dari doGet di Code.gs
// ================================================================
function handleDJP(type, params) {
  // Frontend kirim data via ?payload=JSON (GET) untuk hindari CORS preflight POST
  if (params.payload) {
    try {
      var p = JSON.parse(params.payload);
      for (var k in p) params[k] = p[k];
    } catch(e) {}
  }
  switch (type) {
    case 'djp_users':             return djpGetUsers(params);
    case 'djp_plan_save':         return djpPlanSave(params);
    case 'djp_plan_get':          return djpPlanGet(params);
    case 'djp_plan_delete':       return djpPlanDelete(params);
    case 'djp_realisasi_upload':  return djpRealisasiUpload(params);
    case 'djp_daily':             return djpDaily(params);
    case 'djp_odp_list':          return djpOdpList(params);
    case 'djp_plan_history':      return djpPlanHistory(params);
    case 'djp_hp_plan_save':      return djpHpSave_(params, 'plan');
    case 'djp_hp_real_save':      return djpHpSave_(params, 'real');
    case 'djp_vk_get':            return djpVkGet_(params);
    case 'djp_vk_save':           return djpVkSave_(params);
    case 'djp_vk_status':         return djpVkStatus_(params);
    default:
      return { ok:false, error:'DJP type tidak dikenal: ' + type };
  }
}

// ================================================================
//  djp_users – list SF aktif dari sheet "Update SF"
//  params.kabs (optional) = JSON array kabupaten untuk filter cluster
//    contoh: ["LAMPUNG BARAT","TANGGAMUS","PESISIR BARAT"]
// ================================================================
function djpGetUsers(params) {
  const auth = verifyToken(params.session_token || '');
  if (!auth.ok) return auth;

  // Parse filter kabupaten (opsional)
  let kabFilter = [];
  try {
    if (params.kabs) {
      kabFilter = typeof params.kabs === 'string' ? JSON.parse(params.kabs) : params.kabs;
      kabFilter = kabFilter.map(k => k.toUpperCase().trim());
    }
  } catch(e) {}

  try {
    const ss = SpreadsheetApp.openById(DJP_CONFIG.SF_SHEET_ID);
    const ws = ss.getSheetByName(DJP_CONFIG.SF_SHEET_NAME);
    if (!ws) return { ok:false, error:'Sheet "Update SF" tidak ditemukan.' };

    const rows = ws.getDataRange().getValues().slice(1); // skip header baris 1

    const users = rows
      .filter(r => {
        const status = (r[16] || '').toString().toUpperCase().trim();
        if (status !== 'ACTIVE') return false;
        const nama = (r[1] || '').toString().trim();
        const code = (r[2] || '').toString().trim();
        if (!nama || !code) return false;
        if (kabFilter.length > 0) {
          // Kolom AH (index 33) = kabupaten, fallback ke kolom U (index 20)
          const kab = (r[33] || r[20] || '').toString().trim().toUpperCase();
          return kabFilter.some(k => kab.includes(k) || k.includes(kab));
        }
        return true;
      })
      .map(r => ({
        username: (r[2]  || '').toString().trim(),   // NIK/code
        nama:     (r[1]  || '').toString().trim(),   // nama SF
        kab:      (r[33] || r[20] || '').toString().trim(), // kabupaten (kolom AH, fallback U)
        sto:      (r[19] || '').toString().trim(),   // kode STO
        cluster:  (r[15] || '').toString().trim(),   // cluster string
        role:     'user',
      }))
      .filter(u => u.username);

    // Deduplikasi by username
    const seen = new Set();
    const unique = users.filter(u => {
      if (seen.has(u.username)) return false;
      seen.add(u.username);
      return true;
    });

    return { ok:true, users: unique };
  } catch(e) {
    return { ok:false, error:'djpGetUsers: ' + e.message };
  }
}

// ================================================================
//  djp_plan_save – simpan satu atau banyak baris plan DJP
//  params.rows = JSON array of plan objects
//  params.session_token = token user yang input
// ================================================================
function djpPlanSave(params) {
  const auth = verifyToken(params.session_token || '');
  if (!auth.ok) return auth;

  let rows;
  try {
    rows = (typeof params.rows === 'string') ? JSON.parse(params.rows) : (params.rows || []);
  } catch(e) {
    return { ok:false, error:'Format rows tidak valid (harus JSON array).' };
  }
  if (!Array.isArray(rows) || rows.length === 0) {
    return { ok:false, error:'rows kosong.' };
  }

  // Lock: cegah dua simpan/hapus berjalan bersamaan dan saling menimpa
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);
  } catch(e) {
    return { ok:false, error:'Server sedang memproses simpan lain. Coba lagi sebentar.' };
  }

  const _t0 = Date.now(), _ms = {};
  try {
    const ss = SpreadsheetApp.openById(DJP_CONFIG.SHEET_ID);
    const ws = ss.getSheetByName(DJP_CONFIG.SHEET_PLAN);
    if (!ws) return { ok:false, error:'Sheet DJP_Plan tidak ditemukan.' };
    _ms.open = Date.now() - _t0;

    const now = new Date().toISOString();
    const dibuat_oleh = auth.user.username;

    // Validasi minimum: tgl, username_sf, odp wajib ada di setiap baris
    const bad = rows.filter(r => !/^\d{4}-\d{2}-\d{2}$/.test((r.tgl || '').toString().trim())
                              || !(r.username_sf || '').toString().trim()
                              || !(r.odp || '').toString().trim());
    if (bad.length) {
      return { ok:false, error: bad.length + ' baris tidak valid (tgl/username_sf/odp kosong atau format tgl salah). Tidak ada yang disimpan.' };
    }

    // GANTI, bukan tambah: hapus dulu plan lama untuk setiap (tgl, SF) yang dikirim
    const keySet = {};
    const tglSet = {};
    rows.forEach(r => {
      const t = r.tgl.toString().trim();
      keySet[t + '|' + r.username_sf.toString().trim()] = true;
      tglSet[t] = true;
    });
    const replaced = djpDeletePlanRows_(ws, keySet);
    _ms.hapusLama = Date.now() - _t0;

    const toAppend = rows.map(r => [
      r.tgl          || '',
      r.username_sf  || '',
      r.nama_sf      || '',
      r.odp          || '',
      r.cluster      || '',
      r.kab          || '',
      r.kec          || '',
      r.desa         || '',
      r.lat          || '',
      r.lng          || '',
      r.avai         || '',
      dibuat_oleh,
      now,
      r.tahun        || (r.tgl ? r.tgl.toString().slice(0,4) : new Date().getFullYear().toString()),
    ]);

    // Append batch
    for (let i = 0; i < toAppend.length; i += DJP_CONFIG.BATCH_SIZE) {
      const batch = toAppend.slice(i, i + DJP_CONFIG.BATCH_SIZE);
      ws.getRange(ws.getLastRow() + 1, 1, batch.length, batch[0].length)
        .setValues(batch);
    }


    // Invalidate cache untuk semua tanggal yang tersentuh
    try {
      CacheService.getScriptCache().removeAll(Object.keys(tglSet).map(t => 'djp_plan_' + t));
    } catch(e) {}

    _ms.total = Date.now() - _t0;
    return { ok:true, saved: toAppend.length, replaced: replaced, _ms: _ms };
  } catch(e) {
    return { ok:false, error:'djpPlanSave: ' + e.message };
  } finally {
    lock.releaseLock();
  }
}

// ================================================================
//  djp_plan_get – ambil plan by tanggal (+ optional filter tahun)
//  params.tgl   = 'yyyy-MM-dd'
//  params.tahun = '2025' (opsional, default: ambil dari tgl)
// ================================================================
function djpPlanGet(params) {
  const auth = verifyToken(params.session_token || '');
  if (!auth.ok) return auth;

  const tgl = (params.tgl || '').trim();
  if (!tgl) return { ok:false, error:'Parameter tgl wajib (yyyy-MM-dd).' };
  const tahunFilter = (params.tahun || '').toString().trim();

  // Cache
  const cache = CacheService.getScriptCache();
  const cacheKey = 'djp_plan_' + tgl;
  try {
    const cached = cache.get(cacheKey);
    if (cached) return JSON.parse(cached);
  } catch(e) {}

  try {
    const ss = SpreadsheetApp.openById(DJP_CONFIG.SHEET_ID);
    const ws = ss.getSheetByName(DJP_CONFIG.SHEET_PLAN);
    if (!ws) return { ok:false, error:'Sheet DJP_Plan tidak ditemukan.' };

    const rows = ws.getDataRange().getValues().slice(1); // skip header

    // Tanggal dinormalkan lewat helper bersama (zona waktu CONFIG.TIMEZONE)
    const formatTgl = djpNormTgl;

    const data = rows
      .filter(r => {
        if (formatTgl(r[P.TGL]) !== tgl) return false;
        // Filter tahun: jika ada filter tahun, cocokkan kolom TAHUN atau 4 char awal TGL
        if (tahunFilter) {
          const tahunRow = (r[P.TAHUN] || '').toString().trim()
            || formatTgl(r[P.TGL]).slice(0,4);
          if (tahunRow && tahunRow !== tahunFilter) return false;
        }
        return true;
      })
      .map(r => ({
        tgl:          formatTgl(r[P.TGL]),
        username_sf:  (r[P.USERNAME_SF]||'').toString().trim(),
        nama_sf:      (r[P.NAMA_SF]||'').toString().trim(),
        odp:          (r[P.ODP]||'').toString().trim(),
        cluster:      (r[P.CLUSTER]||'').toString().trim(),
        kab:          (r[P.KAB]||'').toString().trim(),
        kec:          (r[P.KEC]||'').toString().trim(),
        desa:         (r[P.DESA]||'').toString().trim(),
        lat:          parseFloat(r[P.LAT]) || 0,
        lng:          parseFloat(r[P.LNG]) || 0,
        avai:         parseInt(r[P.AVAI]) || 0,
        dibuat_oleh:  (r[P.DIBUAT_OLEH]||'').toString().trim(),
        dibuat_at:    (r[P.DIBUAT_AT]||'').toString().trim(),
        tahun:        (r[P.TAHUN]||'').toString().trim() || formatTgl(r[P.TGL]).slice(0,4),
      }));

    const result = { ok:true, tgl, data, total: data.length };
    try { cache.put(cacheKey, JSON.stringify(result), 300); } catch(e) {} // cache 5 menit
    return result;
  } catch(e) {
    return { ok:false, error:'djpPlanGet: ' + e.message };
  }
}

// ================================================================
//  djp_plan_delete – hapus semua plan untuk tgl + username_sf tertentu
//  params.tgl, params.username_sf
// ================================================================
function djpPlanDelete(params) {
  const auth = verifyToken(params.session_token || '');
  if (!auth.ok) return auth;

  const tgl        = (params.tgl || '').trim();
  const username_sf = (params.username_sf || '').trim();
  if (!tgl || !username_sf) return { ok:false, error:'tgl dan username_sf wajib.' };

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);
  } catch(e) {
    return { ok:false, error:'Server sedang memproses simpan lain. Coba lagi sebentar.' };
  }

  const _t0 = Date.now(), _ms = {};
  try {
    const ss = SpreadsheetApp.openById(DJP_CONFIG.SHEET_ID);
    const ws = ss.getSheetByName(DJP_CONFIG.SHEET_PLAN);
    if (!ws) return { ok:false, error:'Sheet DJP_Plan tidak ditemukan.' };
    _ms.open = Date.now() - _t0;

    const keySet = {};
    keySet[tgl + '|' + username_sf] = true;
    const deleted = djpDeletePlanRows_(ws, keySet);
    _ms.plan = Date.now() - _t0;
    // homepass yang dipilih untuk plan ini ikut dihapus (rumahnya bebas dipilih lagi)
    try { const wh = ss.getSheetByName('DJP_Plan_Homepass'); if (wh) djpHpDeleteKeys_(wh, keySet); } catch(e) {}
    _ms.rumah = Date.now() - _t0;

    // Invalidate cache
    try { CacheService.getScriptCache().remove('djp_plan_' + tgl); } catch(e) {}

    if (deleted === 0) {
      return { ok:false, deleted: 0, error:'Tidak ada baris plan untuk ' + username_sf + ' pada ' + tgl + '.', _ms };
    }
    return { ok:true, deleted, _ms };
  } catch(e) {
    return { ok:false, error:'djpPlanDelete: ' + e.message };
  } finally {
    lock.releaseLock();
  }
}

// ================================================================
//  djp_realisasi_upload – batch append data CSV dari Web Telkomsel
//  params.rows = JSON array, params.session_token
// ================================================================
function djpRealisasiUpload(params) {
  const auth = verifyToken(params.session_token || '');
  if (!auth.ok) return auth;

  let rows;
  try {
    rows = Array.isArray(params.rows) ? params.rows : JSON.parse(params.rows || '[]');
  } catch(e) {
    return { ok:false, error:'Format rows tidak valid.' };
  }
  if (!Array.isArray(rows) || rows.length === 0) {
    return { ok:false, error:'rows kosong.' };
  }
  if (params.format === 'detail_djp') return djpDetailSave_(rows, auth.user.username, djpNormTgl(params.range_min || ''), djpNormTgl(params.range_max || ''));
  // Format Laporan Kunjungan DJP Harian (Web Telkomsel)
  return djpLaporanHarianSave_(rows, auth.user.username);
}

// ================================================================
//  djp_daily – plan + realisasi untuk tanggal tertentu
//  params.tgl = 'yyyy-MM-dd' (default: hari ini)
// ================================================================
function djpDaily(params) {
  const auth = verifyToken(params.session_token || '');
  if (!auth.ok) return auth;

  const tgl = (params.tgl || Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd')).trim();

  // Cache 3 menit
  const cache    = CacheService.getScriptCache();
  const cacheKey = 'djp_daily_' + tgl;
  try {
    const cached = cache.get(cacheKey);
    if (cached) return JSON.parse(cached);
  } catch(e) {}

  try {
    const ss = SpreadsheetApp.openById(DJP_CONFIG.SHEET_ID);

    const normTgl = djpNormTgl; // helper bersama

    // Baca Plan
    const wsPlan = ss.getSheetByName(DJP_CONFIG.SHEET_PLAN);
    const planRows = wsPlan ? wsPlan.getDataRange().getValues().slice(1) : [];
    const plan = planRows
      .filter(r => normTgl(r[P.TGL]) === tgl)
      .map(r => ({
        username_sf: (r[P.USERNAME_SF]||'').toString().trim(),
        nama_sf:     (r[P.NAMA_SF]||'').toString().trim(),
        odp:         (r[P.ODP]||'').toString().trim(),
        cluster:     (r[P.CLUSTER]||'').toString().trim(),
        kab:         (r[P.KAB]||'').toString().trim(),
        kec:         (r[P.KEC]||'').toString().trim(),
        desa:        (r[P.DESA]||'').toString().trim(),
        lat:         parseFloat(r[P.LAT]) || 0,
        lng:         parseFloat(r[P.LNG]) || 0,
      }));

    // Realisasi: SF dianggap sudah ke ODP plan bila desa ODP itu tercatat dikunjungi SF tsb. di DJP_Realisasi_Baru
    const RB = djpRealBaruRead_(tgl), U = x => (x || '').toString().trim().toUpperCase();
    const isImport = {}; planRows.forEach(r => { if (normTgl(r[P.TGL]) === tgl && (r[P.DIBUAT_OLEH] || '').toString().trim() === DJP_IMPORT_TAG) isImport[U(r[P.USERNAME_SF]) + '|' + U(r[P.ODP])] = true; });
    const sfMap = {};
    let totalReal = 0;
    plan.forEach(p => {
      const su = U(p.username_sf);
      if (!sfMap[p.username_sf]) {
        const L = RB.sf[su + '|' + tgl] || null;
        sfMap[p.username_sf] = { username_sf: p.username_sf, nama_sf: p.nama_sf, odp_list: [], dikunjungi: L ? L.dik : null, target: L ? L.target : null };
      }
      const done = !!(RB.desa[su + '|' + U(p.kec) + '|' + U(p.desa) + '|' + tgl] || isImport[su + '|' + U(p.odp)]);
      if (done) totalReal++;
      sfMap[p.username_sf].odp_list.push({ odp: p.odp, cluster: p.cluster, kab: p.kab, kec: p.kec, desa: p.desa, lat: p.lat, lng: p.lng,
        status: done ? 'Dikunjungi' : 'Belum', realisasi: done ? 'Done' : '' });
    });

    // Flat rows untuk tabel DJP Daily (Fix #4)
    const flatRows = [];
    Object.values(sfMap).forEach(sf => {
      sf.odp_list.forEach(o => {
        flatRows.push({
          nama_sf:    sf.nama_sf,
          username_sf:sf.username_sf,
          odp:        o.odp,
          kec:        o.kec,
          desa:       o.desa,
          dikunjungi: sf.dikunjungi,
          target:     sf.target,
          realisasi:  o.realisasi,
        });
      });
    });

    const summary = Object.values(sfMap);
    const result = {
      ok: true,
      tgl,
      total_sf:    summary.length,
      total_plan:  plan.length,
      total_real:  totalReal,
      summary,      // nested (backward compat)
      rows: flatRows, // flat untuk tabel baru (Fix #4)
      updatedAt:   new Date().toISOString(),
    };

    try { cache.put(cacheKey, JSON.stringify(result), 180); } catch(e) {}
    return result;
  } catch(e) {
    return { ok:false, error:'djpDaily: ' + e.message };
  }
}

// ================================================================
//  djp_odp_list – daftar ODP + status Assign & Visit bulan ini
//  params.bulan = 'yyyy-MM' (opsional, default: bulan berjalan)
//  params.kabs  = JSON array kabupaten filter (opsional)
//  Return: { ok, bulan, odp_list: [{odp, occ, avail, kab, kec, desa, assign, visit}] }
// ================================================================
// djpOdpList — hanya return set assign & visit (ODP base data dari data/odp.json di frontend)
function djpOdpList(params) {
  const auth = verifyToken(params.session_token || '');
  if (!auth.ok) return auth;

  const now   = new Date();
  const bulan = (params.bulan || Utilities.formatDate(now, CONFIG.TIMEZONE, 'yyyy-MM')).trim();

  try {
    const ss = SpreadsheetApp.openById(DJP_CONFIG.SHEET_ID);
    const assignSet = {};
    const visitSet  = {};

    // ── 1. Assign: ODP yang di-plan bulan ini ──
    const wsPlan = ss.getSheetByName(DJP_CONFIG.SHEET_PLAN);
    if (wsPlan) {
      wsPlan.getDataRange().getValues().slice(1).forEach(r => {
        if (djpNormTgl(r[P.TGL]).startsWith(bulan)) {
          const odp = (r[P.ODP]||'').toString().trim();
          if (odp) assignSet[odp] = true;
        }
      });
    }

    // ── 2. Visit: ODP plan yang desanya tercatat dikunjungi SF tsb. (DJP_Realisasi_Baru) ──
    const RB = djpRealBaruRead_(bulan), U = x => (x || '').toString().trim().toUpperCase();
    if (wsPlan) {
      wsPlan.getDataRange().getValues().slice(1).forEach(r => {
        const tgl = djpNormTgl(r[P.TGL]); if (!tgl.startsWith(bulan)) return;
        const odp = (r[P.ODP] || '').toString().trim(); if (!odp) return;
        if ((r[P.DIBUAT_OLEH] || '').toString().trim() === DJP_IMPORT_TAG ||
            RB.desa[U(r[P.USERNAME_SF]) + '|' + U(r[P.KEC]) + '|' + U(r[P.DESA]) + '|' + tgl]) visitSet[odp] = true;
      });
    }

    return {
      ok:     true,
      bulan,
      assign: Object.keys(assignSet),   // array nama ODP yang sudah assign
      visit:  Object.keys(visitSet),    // array nama ODP yang sudah visit
    };
  } catch(e) {
    return { ok:false, error:'djpOdpList: ' + e.message };
  }
}

// ================================================================
//  djpPlanHistory – ambil last plan date per ODP untuk rotasi
//  Params: session_token, kab (string, opsional), desas (JSON array string, opsional)
//  Return: { ok, history: { 'ODP_NAME': 'yyyy-MM-dd' } }
// ================================================================
function djpPlanHistory(params) {
  const auth = verifyToken(params.session_token || '');
  if (!auth.ok) return auth;

  let desaFilter = [];
  try {
    if (params.desas) {
      const raw = typeof params.desas === 'string' ? JSON.parse(params.desas) : (params.desas || []);
      desaFilter = raw.map(d => d.toString().trim().toLowerCase());
    }
  } catch(e) {}

  const kabFilter = (params.kab || '').toString().trim().toUpperCase();

  try {
    const ss = SpreadsheetApp.openById(DJP_CONFIG.SHEET_ID);
    const ws = ss.getSheetByName(DJP_CONFIG.SHEET_PLAN);
    if (!ws) return { ok: true, history: {} };

    const rows = ws.getDataRange().getValues().slice(1);

    const normTgl = djpNormTgl; // helper bersama

    // history[odp] = tanggal paling akhir ODP ini di-plan
    const history = {};

    rows.forEach(function(r) {
      const odp  = (r[P.ODP]  || '').toString().trim();
      const kab  = (r[P.KAB]  || '').toString().trim().toUpperCase();
      const desa = (r[P.DESA] || '').toString().trim().toLowerCase();
      const tgl  = normTgl(r[P.TGL]);

      if (!odp || !tgl) return;
      if (kabFilter && kab !== kabFilter) return;
      if (desaFilter.length > 0 && !desaFilter.includes(desa)) return;

      // simpan tanggal terbaru per ODP (untuk rotasi: oldest = highest priority)
      if (!history[odp] || tgl > history[odp]) {
        history[odp] = tgl;
      }
    });

    return { ok: true, history: history };
  } catch(e) {
    return { ok: false, error: 'djpPlanHistory: ' + e.message };
  }
}

// ================================================================
//  IMPORT RIWAYAT KUNJUNGAN: Source WPI → DJP_Plan  (jalankan manual sekali dari editor)
//  - Hanya SCHEDULE CATEGORY = DJP, ODP dikenal di ODPBot, kabupaten WOK LB–WK
//  - 1 baris per SF + ODP + tanggal (check-in ganda dari WPI digabung)
//  - Tidak mengubah/menghapus plan yang sudah ada; aman dijalankan ulang (tidak dobel)
//  - Baris hasil import ditandai DIBUAT_OLEH = 'import Source WPI'
//  - Batalkan dengan djpHapusImportWPI()
// ================================================================
const DJP_IMPORT_TAG = 'import Source WPI';
const DJP_WOK_KAB = {
  'LAMPUNG BARAT': 'LAMPUNG BARAT', 'TANGGAMUS': 'LAMPUNG BARAT', 'PESISIR BARAT': 'LAMPUNG BARAT',
  'LAMPUNG UTARA': 'WAY KANAN', 'WAY KANAN': 'WAY KANAN',
};   // kabupaten → cluster (aturan wilayah per kabupaten)

// ODP-KBI-FP/97 -> ODP-KBI-FP/097 (samakan dengan penulisan ODPBot)
function djpNormOdp(v) {
  return (v || '').toString().trim().toUpperCase().replace(/\/(\d{1,2})$/, (m, n) => '/' + ('00' + n).slice(-3));
}

function djpImportSourceWPI() {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const ss = SpreadsheetApp.openById(DJP_CONFIG.SHEET_ID), src = SpreadsheetApp.openById(DJP_CONFIG.SRC_SHEET_ID);
    const wsWPI = src.getSheetByName('Source WPI');
    const wsODP = src.getSheetByName(DJP_CONFIG.SHEET_ODP);
    const wsPlan = ss.getSheetByName(DJP_CONFIG.SHEET_PLAN);
    if (!wsWPI || !wsODP || !wsPlan) throw new Error('Tab Source WPI / ODPBot / DJP_Plan tidak ditemukan');
    const U = s => (s === null || s === undefined ? '' : s.toString()).trim().toUpperCase();

    // ODPBot → peta ODP (kolom dicari dari header)
    const odpVals = wsODP.getDataRange().getValues();
    const oh = odpVals[0].map(U), oi = n => oh.indexOf(n);
    const iO = oi('ODP'), iLa = oi('LATITUDE'), iLn = oi('LONGITUDE'), iKab = oi('KAB'), iKec = oi('KEC'), iDes = oi('DESA');
    if ([iO, iLa, iLn, iKab, iKec, iDes].some(i => i < 0)) throw new Error('Header ODPBot tidak lengkap');
    const odp = {};
    for (let i = 1; i < odpVals.length; i++) {
      const k = djpNormOdp(odpVals[i][iO]); if (!k || odp[k]) continue;
      odp[k] = { lat: odpVals[i][iLa], lng: odpVals[i][iLn], kab: (odpVals[i][iKab] || '').toString().trim(), kec: (odpVals[i][iKec] || '').toString().trim(), desa: (odpVals[i][iDes] || '').toString().trim() };
    }

    // Kunci plan yang sudah ada: tgl|sf|odp
    const planVals = wsPlan.getDataRange().getValues();
    const ada = {};
    for (let i = 1; i < planVals.length; i++) {
      ada[djpNormTgl(planVals[i][P.TGL]) + '|' + U(planVals[i][P.USERNAME_SF]) + '|' + djpNormOdp(planVals[i][P.ODP])] = true;
    }

    // Source WPI (kolom dicari dari header)
    const w = wsWPI.getDataRange().getValues();
    const wh = w[0].map(U), wi = n => wh.indexOf(n);
    const jCat = wi('SCHEDULE CATEGORY'), jYm = wi('TAHUN BULAN'), jDay = wi('TANGGAL'), jCode = wi('USER CODE'), jName = wi('USER NAME'), jOdp = wi('ODP');
    if ([jCat, jYm, jDay, jCode, jName, jOdp].some(i => i < 0)) throw new Error('Header Source WPI tidak lengkap');
    // Tanggal diambil dari kolom 'Tahun Bulan' (yyyymm) + 'Tanggal' (dd)
    const tglOf = r => {
      const ym = (r[jYm] || '').toString().replace(/\D/g, ''), d = parseInt(r[jDay], 10);
      if (ym.length !== 6 || !(d >= 1 && d <= 31)) return '';
      return ym.slice(0, 4) + '-' + ym.slice(4) + '-' + ('0' + d).slice(-2);
    };

    const now = new Date(), out = [], stat = { djp: 0, tanpaTanggal: 0, odpTakDikenal: 0, luarWOK: 0, ganda: 0, sudahAda: 0, ditambah: 0 };
    for (let i = 1; i < w.length; i++) {
      const r = w[i];
      if (U(r[jCat]) !== 'DJP') continue;
      stat.djp++;
      const tgl = tglOf(r); if (!tgl) { stat.tanpaTanggal++; continue; }
      const odpK = djpNormOdp(r[jOdp]); const o = odp[odpK]; if (!o) { stat.odpTakDikenal++; continue; }
      const cluster = DJP_WOK_KAB[U(o.kab)]; if (!cluster) { stat.luarWOK++; continue; }
      const sf = (r[jCode] || '').toString().trim();
      const key = tgl + '|' + sf.toUpperCase() + '|' + odpK;
      if (ada[key]) { stat[ada[key] === 'baru' ? 'ganda' : 'sudahAda']++; continue; }
      ada[key] = 'baru';
      out.push([tgl, sf, (r[jName] || '').toString().trim(), odpK, cluster,
        o.kab.toUpperCase(), o.kec, o.desa, o.lat, o.lng, '', DJP_IMPORT_TAG, now, tgl.slice(0, 4)]);
    }

    for (let i = 0; i < out.length; i += DJP_CONFIG.BATCH_SIZE) {
      const batch = out.slice(i, i + DJP_CONFIG.BATCH_SIZE);
      wsPlan.getRange(wsPlan.getLastRow() + 1, 1, batch.length, batch[0].length).setValues(batch);
    }
    stat.ditambah = out.length;
    Logger.log(JSON.stringify(stat));
    return stat;
  } finally {
    lock.releaseLock();
  }
}

// ================================================================
//  SEKALI JALAN: IMPORT PLAN 1–12 NOV 2026 DARI TAB 'Lamway NOV_26' → DJP_Plan
//  Kolom dicari dari header baris ke-2: ODP, JADWAL (m/d/yyyy), SF BERTUGAS ... (nama, dipisah koma).
//  Kab/kec/desa/koordinat diambil dari ODPBot. Kode SF dari nama SF yang sudah ada di DJP_Plan.
//  Jalankan: pilih djpImportLamwayNov → Jalankan, lalu lihat Log eksekusi.
//  Batalkan: djpHapusImportLamway.
// ================================================================
const DJP_LAMWAY_TAG = 'import Lamway NOV_26';
const DJP_LAMWAY_SF_EXTRA = { 'MUTO ILLAH': 'SPTLU56' };   // nama SF yang belum pernah ada di plan
function djpImportLamwayNov() {
  const TGL_MIN = '2026-11-01', TGL_MAX = '2026-11-12';
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const ss = SpreadsheetApp.openById(DJP_CONFIG.SHEET_ID), src = SpreadsheetApp.openById(DJP_CONFIG.SRC_SHEET_ID);
    const wsL = src.getSheetByName('Lamway NOV_26'), wsODP = src.getSheetByName(DJP_CONFIG.SHEET_ODP), wsPlan = ss.getSheetByName(DJP_CONFIG.SHEET_PLAN);
    if (!wsL || !wsODP || !wsPlan) throw new Error('Tab Lamway NOV_26 / ODPBot / DJP_Plan tidak ditemukan');
    const U = s => (s === null || s === undefined ? '' : s.toString()).trim().toUpperCase();

    const ov = wsODP.getDataRange().getValues(), oh = ov[0].map(U), oi = n => oh.indexOf(n);
    const iO = oi('ODP'), iLa = oi('LATITUDE'), iLn = oi('LONGITUDE'), iKab = oi('KAB'), iKec = oi('KEC'), iDes = oi('DESA');
    if ([iO, iLa, iLn, iKab, iKec, iDes].some(i => i < 0)) throw new Error('Header ODPBot tidak lengkap');
    const odp = {};
    for (let i = 1; i < ov.length; i++) { const k = djpNormOdp(ov[i][iO]); if (!k || odp[k]) continue;
      odp[k] = { lat: ov[i][iLa], lng: ov[i][iLn], kab: (ov[i][iKab] || '').toString().trim(), kec: (ov[i][iKec] || '').toString().trim(), desa: (ov[i][iDes] || '').toString().trim() }; }

    const pv = wsPlan.getDataRange().getValues(), ada = {}, kode = {};
    for (let i = 1; i < pv.length; i++) {
      ada[djpNormTgl(pv[i][P.TGL]) + '|' + U(pv[i][P.USERNAME_SF]) + '|' + djpNormOdp(pv[i][P.ODP])] = true;
      const nm = U(pv[i][P.NAMA_SF]), us = (pv[i][P.USERNAME_SF] || '').toString().trim();
      if (nm && us && !kode[nm]) kode[nm] = { us, nama: (pv[i][P.NAMA_SF] || '').toString().trim() };
    }
    Object.keys(DJP_LAMWAY_SF_EXTRA).forEach(n => { if (!kode[n]) kode[n] = { us: DJP_LAMWAY_SF_EXTRA[n], nama: n }; });

    const lv = wsL.getDataRange().getValues();
    let hr = -1; for (let i = 0; i < Math.min(5, lv.length); i++) if (lv[i].map(U).indexOf('JADWAL') >= 0) { hr = i; break; }
    if (hr < 0) throw new Error('Header JADWAL tidak ditemukan di Lamway NOV_26');
    const lh = lv[hr].map(U), jO = lh.indexOf('ODP'), jJ = lh.indexOf('JADWAL'), jS = lh.findIndex(h => h.indexOf('SF BERTUGAS') === 0);
    if ([jO, jJ, jS].some(i => i < 0)) throw new Error('Kolom ODP / JADWAL / SF BERTUGAS tidak ditemukan');
    const tglOf = v => {
      if (v instanceof Date) return Utilities.formatDate(v, CONFIG.TIMEZONE, 'yyyy-MM-dd');
      const m = (v || '').toString().trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
      return m ? m[3] + '-' + ('0' + m[1]).slice(-2) + '-' + ('0' + m[2]).slice(-2) : djpNormTgl(v);
    };

    const now = new Date(), out = [], st = { jadwal: 0, ditambah: 0, sudahAda: 0, odpTakDikenal: 0, luarWOK: 0, sfTakDikenal: {} };
    for (let i = hr + 1; i < lv.length; i++) {
      const r = lv[i], tgl = tglOf(r[jJ]);
      if (!tgl || tgl < TGL_MIN || tgl > TGL_MAX) continue;
      const odpK = djpNormOdp(r[jO]), o = odp[odpK];
      const names = (r[jS] || '').toString().split(',').map(x => x.trim()).filter(Boolean);
      if (!names.length) continue;
      if (!o) { st.odpTakDikenal += names.length; continue; }
      const cluster = DJP_WOK_KAB[U(o.kab)]; if (!cluster) { st.luarWOK += names.length; continue; }
      names.forEach(nm => {
        st.jadwal++;
        const sf = kode[U(nm)]; if (!sf) { st.sfTakDikenal[nm] = (st.sfTakDikenal[nm] || 0) + 1; return; }
        const key = tgl + '|' + U(sf.us) + '|' + odpK; if (ada[key]) { st.sudahAda++; return; }
        ada[key] = true;
        out.push([tgl, sf.us, sf.nama, odpK, cluster, o.kab.toUpperCase(), o.kec, o.desa, o.lat, o.lng, '', DJP_LAMWAY_TAG, now, tgl.slice(0, 4)]);
      });
    }
    for (let i = 0; i < out.length; i += DJP_CONFIG.BATCH_SIZE) {
      const b = out.slice(i, i + DJP_CONFIG.BATCH_SIZE), row = wsPlan.getLastRow() + 1;
      wsPlan.getRange(row, 1, b.length, 1).setNumberFormat('@');
      wsPlan.getRange(row, 1, b.length, b[0].length).setValues(b);
    }
    st.ditambah = out.length;
    Logger.log(JSON.stringify(st));
    return st;
  } finally { lock.releaseLock(); }
}
function djpHapusImportLamway() {
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const ws = SpreadsheetApp.openById(DJP_CONFIG.SHEET_ID).getSheetByName(DJP_CONFIG.SHEET_PLAN);
    const v = ws.getDataRange().getValues(), hit = [];
    for (let i = 1; i < v.length; i++) if ((v[i][P.DIBUAT_OLEH] || '').toString().trim() === DJP_LAMWAY_TAG) hit.push(i + 1);
    let end = hit.length - 1;
    while (end >= 0) { let start = end; while (start > 0 && hit[start - 1] === hit[start] - 1) start--; ws.deleteRows(hit[start], end - start + 1); end = start - 1; }
    Logger.log('Dihapus: ' + hit.length + ' baris import Lamway');
    return hit.length;
  } finally { lock.releaseLock(); }
}

// Batalkan import: hapus hanya baris DJP_Plan bertanda 'import Source WPI'
function djpHapusImportWPI() {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const ws = SpreadsheetApp.openById(DJP_CONFIG.SHEET_ID).getSheetByName(DJP_CONFIG.SHEET_PLAN);
    const v = ws.getDataRange().getValues(), hit = [];
    for (let i = 1; i < v.length; i++) if ((v[i][P.DIBUAT_OLEH] || '').toString().trim() === DJP_IMPORT_TAG) hit.push(i + 1);
    let end = hit.length - 1;
    while (end >= 0) {
      let start = end;
      while (start > 0 && hit[start - 1] === hit[start] - 1) start--;
      ws.deleteRows(hit[start], end - start + 1);
      end = start - 1;
    }
    Logger.log('Dihapus: ' + hit.length + ' baris import');
    return hit.length;
  } finally {
    lock.releaseLock();
  }
}


// ================================================================
//  DJP_Realisasi_Baru — kunjungan nyata (1 baris = SF × desa × hari)
//  TGL|KODE_SF|NAMA_SF|PLAN|KAB|KEC|DESA|JML_ODP|DIKUNJUNGI|TARGET_DJP|SUMBER|UPLOADED_BY|UPLOADED_AT
//  PLAN = 'Ada Plan' / kosong. KAB/KEC/DESA hanya diisi bila Ada Plan DAN DIKUNJUNGI > 0 (= kunjungan desa).
// ================================================================
const RB_HEAD = ['TGL','KODE_SF','NAMA_SF','PLAN','KAB','KEC','DESA','JML_ODP','DIKUNJUNGI','TARGET_DJP','SUMBER','UPLOADED_BY','UPLOADED_AT'];
const RB_ADA = 'Ada Plan';
const RB_LAPORAN = 'Laporan Harian', RB_WPI = 'Source WPI';

function djpRealBaruSheet_(ssOpt) {
  const ss = ssOpt || SpreadsheetApp.openById(DJP_CONFIG.SHEET_ID);
  let ws = ss.getSheetByName(DJP_CONFIG.SHEET_REAL2);
  if (!ws) ws = ss.insertSheet(DJP_CONFIG.SHEET_REAL2);
  if (ws.getLastRow() === 0) {
    ws.getRange(1, 1, 1, RB_HEAD.length).setValues([RB_HEAD]).setFontWeight('bold');
    ws.setFrozenRows(1);
    ws.getRange('A:A').setNumberFormat('@');               // tanggal disimpan teks yyyy-MM-dd
  }
  return ws;
}
// Hapus baris yang cocok: filter(row) → true
function djpRealBaruDelete_(ws, match) {
  // Cepat: baca sekali, saring, tulis ulang sekali (tanpa deleteRows berulang).
  // PENGAMAN TANGGAL: kolom TGL selalu ditulis sebagai teks yyyy-MM-dd; bila ada
  // tanggal yang akan hilang, proses dibatalkan sebelum sheet diubah.
  const n = ws.getLastRow() - 1; if (n < 1) return 0;
  const W = RB_HEAD.length, rg = ws.getRange(2, 1, n, W), v = rg.getValues();
  const keep = v.filter(r => !match(r)), hapus = v.length - keep.length;
  if (!hapus) return 0;
  const adaTgl = keep.filter(r => r[0] !== '' && r[0] !== null).length;
  keep.forEach(r => { r[0] = djpNormTgl(r[0]); });
  const sesudah = keep.filter(r => r[0]).length;
  if (sesudah < adaTgl) throw new Error('Dibatalkan: ' + (adaTgl - sesudah) + ' tanggal akan hilang saat menulis ulang DJP_Realisasi_Baru. Sheet tidak diubah.');
  rg.clearContent();
  if (keep.length) {
    const out = ws.getRange(2, 1, keep.length, W);
    ws.getRange(2, 1, keep.length, 1).setNumberFormat('@');
    out.setValues(keep);
    SpreadsheetApp.flush();
    const cek = ws.getRange(2, 1, keep.length, 1).getValues().filter(r => (r[0] || '').toString().trim()).length;
    if (cek < sesudah) throw new Error('Peringatan: setelah ditulis, ' + (sesudah - cek) + ' tanggal kosong di DJP_Realisasi_Baru. Hubungi admin.');
  }
  return hapus;
}
function djpRealBaruAppend_(ws, out) {
  for (let i = 0; i < out.length; i += DJP_CONFIG.BATCH_SIZE) {
    const b = out.slice(i, i + DJP_CONFIG.BATCH_SIZE).map(r => { const x = r.slice(); x[0] = djpNormTgl(x[0]); return x; });
    const row = ws.getLastRow() + 1;
    ws.getRange(row, 1, b.length, 1).setNumberFormat('@');
    ws.getRange(row, 1, b.length, RB_HEAD.length).setValues(b);
  }
}

// ================================================================
//  SEKALI JALAN: PULIHKAN DJP_Realisasi_Baru setelah tanggal hilang
//  1) hapus baris yang kolom TGL-nya kosong
//  2) salin ulang Source WPI dari DJP_Plan (Juni–September)
//  Setelah ini, upload ulang file Detail DJP Oktober & November lewat menu Realisasi DJP.
//  Jalankan: pilih djpPulihkanRealisasi → Jalankan, lalu lihat Log eksekusi.
// ================================================================
function djpPulihkanRealisasi() {
  const ws = djpRealBaruSheet_();
  const n = ws.getLastRow() - 1;
  if (n > 0) ws.getRange(2, 1, n, 1).setNumberFormat('@');
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  let dihapus = 0;
  try { dihapus = djpRealBaruDelete_(ws, r => !djpNormTgl(r[0])); }
  finally { lock.releaseLock(); }
  Logger.log('Langkah 1: ' + dihapus + ' baris tanpa tanggal dihapus.');
  const wpi = djpSalinWPIKeRealisasi();
  Logger.log('Langkah 2: ' + wpi + ' baris Source WPI disalin ulang dari DJP_Plan.');
  Logger.log('Langkah 3: upload ulang file Detail DJP Oktober dan November lewat menu Realisasi DJP di dashboard.');
}

// Upload laporan harian Web Telkomsel: rows = [{tgl, kode_sf, nama_sf, target, dikunjungi}]
// Desa diambil dari DJP_Plan (SF yang sama, tanggal yang sama).
function djpLaporanHarianSave_(rows, by) {
  const lock = LockService.getScriptLock();
  try { lock.waitLock(30000); } catch (e) { return { ok:false, error:'Server sedang sibuk, coba lagi.' }; }
  try {
    const U = x => (x || '').toString().trim().toUpperCase();
    const lap = {}, tglSet = {};
    rows.forEach(r => {
      const tgl = djpNormTgl(r.tgl), sf = U(r.kode_sf); if (!/^\d{4}-\d{2}-\d{2}$/.test(tgl) || !sf) return;
      lap[tgl + '|' + sf] = { tgl, sf, nama: (r.nama_sf || '').toString().trim(), target: +r.target || 0, dik: +r.dikunjungi || 0 };
      tglSet[tgl] = true;
    });
    const keys = Object.keys(lap); if (!keys.length) return { ok:false, error:'Tidak ada baris valid (Tanggal / Kode SF kosong).' };

    // Plan per (tgl|SF) → desa
    const plan = {};
    SpreadsheetApp.openById(DJP_CONFIG.SHEET_ID).getSheetByName(DJP_CONFIG.SHEET_PLAN).getDataRange().getValues().slice(1).forEach(p => {
      const tgl = djpNormTgl(p[P.TGL]); if (!tglSet[tgl]) return;
      if ((p[P.DIBUAT_OLEH] || '').toString().trim() === DJP_IMPORT_TAG) return;
      const k = tgl + '|' + U(p[P.USERNAME_SF]); if (!lap[k]) return;
      const dk = U(p[P.KEC]) + '|' + U(p[P.DESA]);
      const g = (plan[k] = plan[k] || {}); g[dk] = g[dk] || { kab: U(p[P.KAB]), kec: (p[P.KEC] || '').toString().trim(), desa: (p[P.DESA] || '').toString().trim(), n: 0 }; g[dk].n++;
    });

    const now = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss'), out = [];
    let terplan = 0, tanpaPlan = 0, dikunjungi = 0;
    keys.forEach(k => {
      const L = lap[k], desas = plan[k] ? Object.values(plan[k]) : [];
      if (desas.length) terplan++; else tanpaPlan++;
      if (L.dik > 0) dikunjungi++;
      if (desas.length && L.dik > 0) desas.forEach(d => out.push([L.tgl, L.sf, L.nama, RB_ADA, d.kab, d.kec, d.desa, d.n, L.dik, L.target, RB_LAPORAN, by, now]));
      else out.push([L.tgl, L.sf, L.nama, desas.length ? RB_ADA : '', '', '', '', '', L.dik, L.target, RB_LAPORAN, by, now]);
    });

    const ws = djpRealBaruSheet_();
    // (tanggal, SF) yang sudah punya data Detail DJP tidak ditimpa laporan harian (detail lebih akurat)
    const adaDetail = {};
    if (ws.getLastRow() > 1) ws.getRange(2, 1, ws.getLastRow() - 1, 11).getValues().forEach(r => { if (r[10] === 'Detail DJP') adaDetail[djpNormTgl(r[0]) + '|' + U(r[1])] = true; });
    const outF = out.filter(r => !adaDetail[r[0] + '|' + r[1]]);
    out.length = 0; outF.forEach(r => out.push(r));
    const replaced = djpRealBaruDelete_(ws, r => r[10] === RB_LAPORAN && lap[djpNormTgl(r[0]) + '|' + U(r[1])]);
    djpRealBaruAppend_(ws, out);
    try { CacheService.getScriptCache().removeAll(Object.keys(tglSet).map(t => 'djp_daily_' + t)); } catch (e) {}
    return { ok:true, sf: keys.length, baris: out.length, replaced, terplan, tanpaPlan, dikunjungi };
  } catch (e) {
    return { ok:false, error:'djpLaporanHarianSave: ' + e.message };
  } finally { lock.releaseLock(); }
}

// ================================================================
//  SEKALI JALAN: SALIN baris "import Source WPI" dari DJP_Plan → DJP_Realisasi_Baru
//  Jalankan manual dari editor: pilih djpSalinWPIKeRealisasi → Jalankan.
//  Baris di DJP_Plan TIDAK dihapus (tetap dipakai rotasi ODP / Last Plan). Aman diulang.
// ================================================================
function djpSalinWPIKeRealisasi() {
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const U = x => (x || '').toString().trim().toUpperCase();
    const v = SpreadsheetApp.openById(DJP_CONFIG.SHEET_ID).getSheetByName(DJP_CONFIG.SHEET_PLAN).getDataRange().getValues();
    const grp = {}, perSFHari = {};
    for (let i = 1; i < v.length; i++) {
      const p = v[i]; if ((p[P.DIBUAT_OLEH] || '').toString().trim() !== DJP_IMPORT_TAG) continue;
      const tgl = djpNormTgl(p[P.TGL]), sf = U(p[P.USERNAME_SF]); if (!tgl || !sf) continue;
      const k = tgl + '|' + sf + '|' + U(p[P.KEC]) + '|' + U(p[P.DESA]);
      grp[k] = grp[k] || { tgl, sf, nama: (p[P.NAMA_SF] || '').toString().trim(), kab: U(p[P.KAB]), kec: (p[P.KEC] || '').toString().trim(), desa: (p[P.DESA] || '').toString().trim(), n: 0 };
      grp[k].n++; perSFHari[tgl + '|' + sf] = (perSFHari[tgl + '|' + sf] || 0) + 1;
    }
    const g = Object.values(grp);
    if (!g.length) { Logger.log('Tidak ada baris import Source WPI di DJP_Plan.'); return 0; }
    const now = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
    const out = g.map(x => [x.tgl, x.sf, x.nama, RB_ADA, x.kab, x.kec, x.desa, x.n, perSFHari[x.tgl + '|' + x.sf], '', RB_WPI, 'import Source WPI', now]);
    const ws = djpRealBaruSheet_();
    const old = djpRealBaruDelete_(ws, r => r[10] === RB_WPI);   // aman diulang
    djpRealBaruAppend_(ws, out);
    Logger.log('Disalin: ' + out.length + ' baris (SF×desa×hari) ke DJP_Realisasi_Baru; ganti lama: ' + old + '. DJP_Plan tidak diubah.');
    return out.length;
  } finally { try { lock.releaseLock(); } catch (e) {} }
}


// ================================================================
//  SEKALI JALAN: ubah DJP_Realisasi_Baru format lama (tanpa kolom PLAN) → format baru
//  Sisipkan kolom PLAN setelah NAMA_SF, rapikan isi sesuai aturan:
//   - Ada Plan + Dikunjungi > 0 → KAB/KEC/DESA terisi
//   - Ada Plan + Dikunjungi 0   → PLAN = 'Ada Plan', KAB/KEC/DESA kosong
//   - Tanpa plan                → semua kosong
//  Jalankan sekali: pilih djpRealBaruTambahKolomPlan → Jalankan.
// ================================================================
function djpRealBaruTambahKolomPlan() {
  const ws = SpreadsheetApp.openById(DJP_CONFIG.SHEET_ID).getSheetByName(DJP_CONFIG.SHEET_REAL2);
  if (!ws) throw new Error('Tab DJP_Realisasi_Baru tidak ada');
  if ((ws.getRange(1, 4).getValue() || '').toString().trim().toUpperCase() === 'PLAN') { Logger.log('Kolom PLAN sudah ada.'); return; }
  ws.insertColumnAfter(3);
  ws.getRange(1, 1, 1, RB_HEAD.length).setValues([RB_HEAD]).setFontWeight('bold');
  const n = ws.getLastRow() - 1; if (n < 1) return;
  const rg = ws.getRange(2, 4, n, 4), v = rg.getValues();        // PLAN | KAB | KEC | DESA
  const dik = ws.getRange(2, 9, n, 1).getValues();
  const out = v.map((r, i) => {
    const kab = (r[1] || '').toString().trim(), desa = (r[3] || '').toString().trim();
    const adaPlan = !!(kab || desa);                               // format lama: KAB terisi = SF punya plan
    if (adaPlan && desa && (+dik[i][0] > 0)) return [RB_ADA, r[1], r[2], r[3]];
    return [adaPlan ? RB_ADA : '', '', '', ''];
  });
  rg.setValues(out);
  Logger.log('Kolom PLAN ditambahkan, ' + n + ' baris dirapikan.');
}


// ================================================================
//  Upload Detail DJP (per homepass, sudah dirangkum di web menjadi SF × desa × hari)
//  rows = [{tgl, kode_sf, nama_sf, kab, kec, desa, jml_odp, dikunjungi, target}]
//  Mengganti baris Laporan Harian / Detail DJP untuk (tanggal, SF) yang sama.
// ================================================================
const RB_DETAIL = 'Detail DJP';
function djpDetailSave_(rows, by, rMin, rMax) {
  const lock = LockService.getScriptLock();
  try { lock.waitLock(30000); } catch (e) { return { ok:false, error:'Server sedang sibuk, coba lagi.' }; }
  try {
    const U = x => (x || '').toString().trim().toUpperCase();
    const keys = {}, tglSet = {};
    rows.forEach(r => { const t = djpNormTgl(r.tgl); if (t && r.kode_sf) { keys[t + '|' + U(r.kode_sf)] = true; tglSet[t] = true; } });
    if (!Object.keys(keys).length) return { ok:false, error:'Tidak ada baris valid.' };
    // SF punya plan web di tanggal itu?
    const ada = {};
    const ss = SpreadsheetApp.openById(DJP_CONFIG.SHEET_ID);           // buka sekali saja (spreadsheet besar)
    const wp = ss.getSheetByName(DJP_CONFIG.SHEET_PLAN), np = wp.getLastRow() - 1;
    if (np > 0) {
      const ab = wp.getRange(2, 1, np, 2).getValues(), by_ = wp.getRange(2, P.DIBUAT_OLEH + 1, np, 1).getValues();   // TGL, USERNAME_SF, DIBUAT_OLEH saja
      for (let i = 0; i < np; i++) {
        const t = djpNormTgl(ab[i][0]); if (!tglSet[t]) continue;
        if ((by_[i][0] || '').toString().trim() === DJP_IMPORT_TAG) continue;
        ada[t + '|' + U(ab[i][1])] = true;
      }
    }
    const now = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
    let terplan = 0, dikunjungi = 0;
    const out = rows.filter(r => djpNormTgl(r.tgl) && r.kode_sf).map(r => {
      const t = djpNormTgl(r.tgl), sf = U(r.kode_sf), pl = ada[t + '|' + sf] ? RB_ADA : '';
      if (pl) terplan++; if (+r.dikunjungi > 0) dikunjungi++;
      return [t, sf, (r.nama_sf || '').toString().trim(), pl, U(r.kab), (r.kec || '').toString().trim(), (r.desa || '').toString().trim(),
              +r.jml_odp || 0, +r.dikunjungi || 0, +r.target || 0, RB_DETAIL, by, now];
    });
    const ws = djpRealBaruSheet_(ss);
    // File detail mewakili seluruh periodenya: data SF yang sama dalam rentang tanggal file diganti semua
    const sfSet = {}; Object.keys(keys).forEach(k => { sfSet[k.split('|')[1]] = true; });
    const inRange = t => rMin && rMax && t >= rMin && t <= rMax;
    const replaced = djpRealBaruDelete_(ws, r => { if (r[10] !== RB_LAPORAN && r[10] !== RB_DETAIL) return false;
      const t = djpNormTgl(r[0]), sf = U(r[1]); return keys[t + '|' + sf] || (sfSet[sf] && inRange(t)); });
    djpRealBaruAppend_(ws, out);
    try { CacheService.getScriptCache().removeAll(Object.keys(tglSet).map(t => 'djp_daily_' + t)); } catch (e) {}
    return { ok:true, baris: out.length, replaced, sf: Object.keys(keys).length, terplan, dikunjungi };
  } catch (e) {
    return { ok:false, error:'djpDetailSave: ' + e.message };
  } finally { lock.releaseLock(); }
}


// ================================================================
//  CATATAN PER HOMEPASS
//  DJP_Plan_Homepass      : homepass yang masuk file upload SELA (dari Plan DJP)
//  DJP_Realisasi_Homepass : homepass berstatus CHECKOUT dari file Detail DJP
//  Kolom: TGL | SF_CODE | ODP | HOMEPASS_ID | OLEH | WAKTU
//  plan → ditambahkan (append). real → tanggal yang sama diganti (upload ulang tidak dobel).
// ================================================================
const HP_HEAD = ['TGL','SF_CODE','ODP','HOMEPASS_ID','OLEH','WAKTU'];
// Hapus catatan homepass untuk pasangan tanggal|SF (dibaca hanya kolom A:B)
function djpHpDeleteKeys_(ws, keySet) {
  const last = ws.getLastRow(); if (last < 2) return 0;
  const vals = ws.getRange(2, 1, last - 1, 2).getValues(), hit = [];
  for (let i = 0; i < vals.length; i++) if (keySet[djpNormTgl(vals[i][0]) + '|' + String(vals[i][1] || '').trim()]) hit.push(i + 2);
  return djpHapusBaris_(ws, hit);
}
function djpHpSheet_(nama) {
  const ss = SpreadsheetApp.openById(DJP_CONFIG.SHEET_ID);
  let ws = ss.getSheetByName(nama);
  if (!ws) ws = ss.insertSheet(nama);
  if (ws.getLastRow() === 0) {
    ws.getRange(1, 1, 1, HP_HEAD.length).setValues([HP_HEAD]).setFontWeight('bold');
    ws.setFrozenRows(1);
    ws.getRange('A:D').setNumberFormat('@');
  }
  return ws;
}
function djpHpSave_(params, jenis) {
  const auth = verifyToken(params.session_token || '');
  if (!auth.ok) return auth;
  let rows;
  try { rows = Array.isArray(params.rows) ? params.rows : JSON.parse(params.rows || '[]'); } catch (e) { return { ok:false, error:'Format rows tidak valid.' }; }
  rows = (rows || []).filter(r => r && r.tgl && r.hp);
  if (!rows.length) return { ok:false, error:'rows kosong.' };
  const nama = jenis === 'plan' ? 'DJP_Plan_Homepass' : 'DJP_Realisasi_Homepass';
  const now = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
  const out = rows.map(r => [djpNormTgl(r.tgl), String(r.sf || ''), String(r.odp || ''), String(r.hp), auth.user.username, now]);
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const ws = djpHpSheet_(nama);
    if (jenis === 'plan') {
      // ganti catatan tanggal|SF yang dikirim (unduh ulang / pilih ulang tidak membuat data dobel)
      const keys = {}; out.forEach(r => keys[r[0] + '|' + r[1]] = 1);
      djpHpDeleteKeys_(ws, keys);
    }
    if (jenis === 'real') {
      // ganti tanggal yang ada di kiriman ini
      const tgls = {}; out.forEach(r => tgls[r[0]] = 1);
      const n = ws.getLastRow() - 1;
      if (n > 0) {
        const lama = ws.getRange(2, 1, n, HP_HEAD.length).getValues();
        const sisa = lama.filter(r => !tgls[djpNormTgl(r[0])]);
        if (sisa.length !== lama.length) {
          ws.getRange(2, 1, n, HP_HEAD.length).clearContent();
          if (sisa.length) { ws.getRange(2, 1, sisa.length, 1).setNumberFormat('@'); ws.getRange(2, 1, sisa.length, HP_HEAD.length).setValues(sisa.map(r => { r[0] = djpNormTgl(r[0]); return r; })); }
        }
      }
    }
    for (let i = 0; i < out.length; i += 5000) {
      const b = out.slice(i, i + 5000), row = ws.getLastRow() + 1;
      ws.getRange(row, 1, b.length, 4).setNumberFormat('@');
      ws.getRange(row, 1, b.length, HP_HEAD.length).setValues(b);
    }
  } finally { lock.releaseLock(); }
  return { ok:true, saved: out.length };
}

// ================================================================
//  VALIDASI KENDALA TEKNIK  (sheet Validasi_Kendala di spreadsheet KALA RIMBA – Data DJP)
//  1 baris = 1 order. Simpan ulang memperbarui hasil cek, TIDAK menghapus status tindak lanjut.
// ================================================================
const VK_HEAD = ['ORDER_ID','PELANGGAN','STO','SUB_STATUS','ODP_ORDER','TIKOR_SURVEI','REKOMENDASI','JML_ODP_250',
  'ODP_TERDEKAT','JARAK_JALAN_M','PORT','DAFTAR_ODP','WORKLOG','TGL_ORDER','BULAN_ORDER','DICEK_AT','DICEK_OLEH',
  'PERTAMA_DITANDAI','TL_STATUS','TL_CATATAN','TL_OLEH','TL_AT','STATUS_MYTIF','STATUS_MYTIF_AT'];
const VK_TL = VK_HEAD.indexOf('TL_STATUS');   // 4 kolom tindak lanjut (TL_*) dipertahankan saat simpan ulang
const VK_SM = VK_HEAD.indexOf('STATUS_MYTIF'); // '' = masih kendala teknik di unggahan terakhir

function vkSheet_() {
  const ss = SpreadsheetApp.openById(DJP_CONFIG.SHEET_ID);
  let ws = ss.getSheetByName('Validasi_Kendala');
  if (!ws) ws = ss.insertSheet('Validasi_Kendala');
  if (ws.getLastRow() === 0) {
    ws.getRange(1, 1, 1, VK_HEAD.length).setValues([VK_HEAD]).setFontWeight('bold');
    ws.setFrozenRows(1);
    ws.getRange(1, 1, ws.getMaxRows(), VK_HEAD.length).setNumberFormat('@');
  } else if (ws.getLastColumn() < VK_HEAD.length) {
    ws.getRange(1, 1, 1, VK_HEAD.length).setValues([VK_HEAD]).setFontWeight('bold');   // kolom baru ditambah di ujung kanan
  }
  return ws;
}
function vkRead_(ws) {
  const n = ws.getLastRow() - 1;
  return n > 0 ? ws.getRange(2, 1, n, VK_HEAD.length).getValues().map(r => r.map(v => v instanceof Date ? Utilities.formatDate(v, CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm') : String(v))) : [];
}

function djpVkGet_(params) {
  const auth = verifyToken(params.session_token || ''); if (!auth.ok) return auth;
  const rows = vkRead_(vkSheet_());
  return { ok:true, head: VK_HEAD, rows };
}

function djpVkSave_(params) {
  const auth = verifyToken(params.session_token || ''); if (!auth.ok) return auth;
  let rows;
  try { rows = Array.isArray(params.rows) ? params.rows : JSON.parse(params.rows || '[]'); } catch (e) { return { ok:false, error:'Format rows tidak valid.' }; }
  rows = (rows || []).filter(r => r && r.ORDER_ID);
  if (!rows.length && !(Array.isArray(params.selesai) && params.selesai.length)) return { ok:false, error:'rows kosong.' };
  const now = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm');
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const ws = vkSheet_(), lama = vkRead_(ws), pos = {};
    lama.forEach((r, i) => pos[r[0]] = i);
    let baru = 0, ubah = 0;
    // order yang tidak lagi kendala teknik di unggahan terbaru: hanya kolom STATUS_MYTIF yang diubah
    let ditandai = 0;
    (Array.isArray(params.selesai) ? params.selesai : []).forEach(id => {
      const i = pos[id]; if (i === undefined) return;
      if (!lama[i][VK_SM]) { lama[i][VK_SM] = 'Sudah tidak kendala teknik di MyTIF'; lama[i][VK_SM + 1] = now; ditandai++; }
    });
    rows.forEach(o => {
      const i = pos[o.ORDER_ID], old = i === undefined ? null : lama[i];
      const perlu = /^Perlu dicek ulang/i.test(o.REKOMENDASI || '');
      const r = VK_HEAD.map((h, j) => {
        if (j >= VK_TL && j < VK_TL + 4) return old ? old[j] : '';    // status tindak lanjut tidak disentuh
        if (h === 'STATUS_MYTIF') return '';                             // ada di unggahan = masih kendala teknik
        if (h === 'STATUS_MYTIF_AT') return now;
        if (h === 'DICEK_AT') return now;
        if (h === 'DICEK_OLEH') return auth.user.username;
        if (h === 'PERTAMA_DITANDAI') return (old && old[j]) || (perlu ? now : '');
        return o[h] == null ? '' : String(o[h]);
      });
      if (old) { lama[i] = r; ubah++; } else { pos[o.ORDER_ID] = lama.length; lama.push(r); baru++; }
    });
    if (lama.length) ws.getRange(2, 1, lama.length, VK_HEAD.length).setNumberFormat('@').setValues(lama);
    return { ok:true, baru, diperbarui: ubah, selesai: ditandai, total: lama.length };
  } finally { lock.releaseLock(); }
}

function djpVkStatus_(params) {
  const auth = verifyToken(params.session_token || ''); if (!auth.ok) return auth;
  const id = String(params.order_id || '').trim(); if (!id) return { ok:false, error:'order_id kosong.' };
  const BOLEH = ['', 'Sudah diminta cek ke teknisi', 'Valid kendala', 'Tidak valid, bisa dipasang'];
  const st = String(params.status || ''); if (BOLEH.indexOf(st) === -1) return { ok:false, error:'Status tidak dikenal.' };
  const now = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm');
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const ws = vkSheet_(), n = ws.getLastRow() - 1; if (n < 1) return { ok:false, error:'Order tidak ditemukan.' };
    const ids = ws.getRange(2, 1, n, 1).getValues().map(r => String(r[0]));
    const i = ids.indexOf(id); if (i === -1) return { ok:false, error:'Order tidak ditemukan.' };
    const v = [st, String(params.catatan || '').slice(0, 300), auth.user.username, now];
    ws.getRange(i + 2, VK_TL + 1, 1, 4).setNumberFormat('@').setValues([v]);
    return { ok:true, tl: v };
  } finally { lock.releaseLock(); }
}
