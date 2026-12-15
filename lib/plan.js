// ================================================================
//  Baca sheet DJP_Plan (Plan DJP) untuk menu Timeline Desa.
//  Read-only via Sheets API (API key) — sheet harus "Anyone with link can view".
//  Kolom: A TGL | B USERNAME_SF | C NAMA_SF | D ODP | E CLUSTER | F KAB | G KEC | H DESA
// ================================================================

const { google } = require('googleapis');

const PLAN_SHEET_ID = '18jxQHXok1Hd5IXrpB06JzkMEp1gEUevlDq49nTiqrK4';   // KALA RIMBA – Data DJP
const TTL_MS = 60 * 1000;
let _rows = null, _ts = 0, _inflight = null;

// Terima 'yyyy-MM-dd', 'dd/MM/yyyy', 'd/M/yyyy', atau serial tanggal Sheets → 'yyyy-MM-dd'
function normTgl(v) {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'number' && v > 30000 && v < 80000) {
    const d = new Date(Math.round((v - 25569) * 86400e3));
    return d.toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return '';
}

async function loadAll() {
  const sheets = google.sheets({ version: 'v4', auth: process.env.SHEETS_API_KEY });
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: PLAN_SHEET_ID,
    range: 'DJP_Plan!A2:N',
    valueRenderOption: 'UNFORMATTED_VALUE',
    dateTimeRenderOption: 'SERIAL_NUMBER',
  });
  const out = [];
  for (const r of res.data.values || []) {
    const tgl = normTgl(r[0]);
    const odp = (r[3] || '').toString().trim();
    if (!tgl || !odp) continue; // lewati baris kosong
    out.push({
      tgl,
      username_sf: (r[1] || '').toString().trim(),
      nama_sf:     (r[2] || '').toString().trim(),
      odp,
      kab:  (r[5] || '').toString().trim().toUpperCase(),
      kec:  (r[6] || '').toString().trim(),
      desa: (r[7] || '').toString().trim(),
      kab_asli: (r[5] || '').toString().trim(),
      cluster: (r[4] || '').toString().trim(),
      lat: parseFloat(r[8]) || 0,
      lng: parseFloat(r[9]) || 0,
      avai: parseInt(r[10]) || 0,
      dibuat_oleh: (r[11] || '').toString().trim(),
      dibuat_at: (r[12] || '').toString().trim(),
      tahun: (r[13] || '').toString().trim() || tgl.slice(0, 4),
    });
  }
  return out;
}

// periode 'YYYY-MM' → baris plan bulan itu
async function getPlanMonth(periode) {
  if (!_rows || Date.now() - _ts > TTL_MS) {
    if (!_inflight) {
      _inflight = loadAll()
        .then(rows => { _rows = rows; _ts = Date.now(); })
        .finally(() => { _inflight = null; });
    }
    await _inflight;
  }
  const p = String(periode || '');
  return { ok: true, periode: p, data: _rows.filter(r => r.tgl.slice(0, 7) === p) };
}

// Plan satu tanggal (pengganti djp_plan_get di Apps Script). segar=1 → baca ulang sheet.
async function getPlanTgl(tgl, segar) {
  if (segar) { _rows = null; _ts = 0; }
  if (!_rows || Date.now() - _ts > TTL_MS) {
    if (!_inflight) _inflight = loadAll().then(rows => { _rows = rows; _ts = Date.now(); }).finally(() => { _inflight = null; });
    await _inflight;
  }
  const t = String(tgl || '').trim();
  const data = _rows.filter(r => r.tgl === t).map(r => ({ ...r, kab: r.kab_asli }));
  return { ok: true, tgl: t, data, total: data.length };
}

// Riwayat rotasi: { ODP: tanggal terakhir diplan } untuk satu kabupaten (pengganti djp_plan_history di Apps Script)
async function getPlanHist(kab) {
  if (!_rows || Date.now() - _ts > TTL_MS) {
    if (!_inflight) _inflight = loadAll().then(rows => { _rows = rows; _ts = Date.now(); }).finally(() => { _inflight = null; });
    await _inflight;
  }
  const K = String(kab || '').trim().toUpperCase(), history = {};
  for (const r of _rows) { if (K && r.kab !== K) continue; if (!history[r.odp] || r.tgl > history[r.odp]) history[r.odp] = r.tgl; }
  return { ok: true, history };
}

// ── Kunjungan nyata: tab DJP_Realisasi_Baru (1 baris = SF × desa × hari) ──
// A TGL | B KODE_SF | C NAMA_SF | D PLAN | E KAB | F KEC | G DESA | H JML_ODP | I DIKUNJUNGI | J TARGET_DJP | K SUMBER
// Hanya baris ber-DESA dan DIKUNJUNGI > 0 yang dihitung kunjungan.
let _real = null, _realTs = 0, _realInflight = null;
async function loadReal() {
  const sheets = google.sheets({ version: 'v4', auth: process.env.SHEETS_API_KEY });
  let vals = [];
  try {
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId: PLAN_SHEET_ID, range: 'DJP_Realisasi_Baru!A2:K',
      valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER',
    });
    vals = res.data.values || [];
  } catch (e) { vals = []; }   // tab belum dibuat
  const out = [], sfAll = {};
  for (const r of vals) {
    { const t0 = normTgl(r[0]), su = (r[1] || '').toString().trim().toUpperCase();
      if (t0 && su) { const k = su + '|' + t0, dk = +r[8] || 0; sfAll[k] = { dik: Math.max(dk, (sfAll[k] || {}).dik || 0), target: +r[9] || 0 }; } }
    const tgl = normTgl(r[0]), desa = (r[6] || '').toString().trim();
    if (!tgl || !desa || !(Number(r[8]) > 0)) continue;
    out.push({
      tgl, username_sf: (r[1] || '').toString().trim().toUpperCase(), nama_sf: (r[2] || '').toString().trim(),
      odp: '', kab: (r[4] || '').toString().trim().toUpperCase(), kec: (r[5] || '').toString().trim(), desa,
      jml_odp: Number(r[7]) || 0, dikunjungi: Number(r[8]) || 0, sumber: (r[10] || '').toString().trim(),
    });
  }
  _realSf = sfAll;
  return out;
}
let _realSf = {};
async function ensureReal() {
  if (!_real || Date.now() - _realTs > TTL_MS) {
    if (!_realInflight) _realInflight = loadReal().then(rows => { _real = rows; _realTs = Date.now(); }).finally(() => { _realInflight = null; });
    await _realInflight;
  }
}
async function ensurePlan() {
  if (!_rows || Date.now() - _ts > TTL_MS) {
    if (!_inflight) _inflight = loadAll().then(rows => { _rows = rows; _ts = Date.now(); }).finally(() => { _inflight = null; });
    await _inflight;
  }
}
const IMPORT_TAG = 'import Source WPI';
const U = x => (x || '').toString().trim().toUpperCase();
function realDesaSet(prefix) {
  const m = {};
  for (const r of _real) if (r.tgl.startsWith(prefix)) m[r.username_sf + '|' + U(r.kec) + '|' + U(r.desa) + '|' + r.tgl] = true;
  return m;
}
// DJP Daily (pengganti djp_daily di Apps Script) — format jawaban sama
async function getDaily(tgl, segar) {
  if (segar) { _rows = null; _real = null; }
  await Promise.all([ensurePlan(), ensureReal()]);
  const desa = realDesaSet(tgl), sfMap = {}; let totalReal = 0, nPlan = 0;
  for (const p of _rows) {
    if (p.tgl !== tgl) continue; nPlan++;
    const su = U(p.username_sf);
    if (!sfMap[p.username_sf]) { const L = _realSf[su + '|' + tgl] || null;
      sfMap[p.username_sf] = { username_sf: p.username_sf, nama_sf: p.nama_sf, odp_list: [], dikunjungi: L ? L.dik : null, target: L ? L.target : null }; }
    const done = !!(desa[su + '|' + U(p.kec) + '|' + U(p.desa) + '|' + tgl] || p.dibuat_oleh === IMPORT_TAG);
    if (done) totalReal++;
    sfMap[p.username_sf].odp_list.push({ odp: p.odp, cluster: p.cluster, kab: p.kab_asli, kec: p.kec, desa: p.desa, lat: p.lat, lng: p.lng,
      status: done ? 'Dikunjungi' : 'Belum', realisasi: done ? 'Done' : '' });
  }
  const summary = Object.values(sfMap), rows = [];
  summary.forEach(sf => sf.odp_list.forEach(o => rows.push({ nama_sf: sf.nama_sf, username_sf: sf.username_sf, odp: o.odp, kec: o.kec, desa: o.desa,
    dikunjungi: sf.dikunjungi, target: sf.target, realisasi: o.realisasi })));
  return { ok: true, tgl, total_sf: summary.length, total_plan: nPlan, total_real: totalReal, summary, rows, updatedAt: new Date().toISOString() };
}
// Daftar ODP sudah di-assign / sudah dikunjungi dalam satu bulan (pengganti djp_odp_list)
async function getOdpList(bulan) {
  await Promise.all([ensurePlan(), ensureReal()]);
  const desa = realDesaSet(bulan), a = {}, v = {};
  for (const p of _rows) {
    if (!p.tgl.startsWith(bulan)) continue; a[p.odp] = true;
    if (p.dibuat_oleh === IMPORT_TAG || desa[U(p.username_sf) + '|' + U(p.kec) + '|' + U(p.desa) + '|' + p.tgl]) v[p.odp] = true;
  }
  return { ok: true, bulan, assign: Object.keys(a), visit: Object.keys(v) };
}
async function getRealMonth(periode) {
  if (!_real || Date.now() - _realTs > TTL_MS) {
    if (!_realInflight) _realInflight = loadReal().then(rows => { _real = rows; _realTs = Date.now(); }).finally(() => { _realInflight = null; });
    await _realInflight;
  }
  const p = String(periode || '');
  return { ok: true, periode: p, data: _real.filter(r => r.tgl.slice(0, 7) === p) };
}


// ── Riwayat per homepass: { visited: {HP: tgl terakhir}, planned: {HP: tgl terakhir} } ──
let _hp = null, _hpTs = 0, _hpInflight = null;
async function loadHp() {
  const sheets = google.sheets({ version: 'v4', auth: process.env.SHEETS_API_KEY });
  // dibaca terpisah: tab yang belum ada (mis. belum pernah unduh file SELA) tidak menggagalkan tab lainnya
  const get = range => sheets.spreadsheets.values.get({ spreadsheetId: PLAN_SHEET_ID, range,
    valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER' }).then(r => r.data).catch(() => null);
  const [vr, pr] = await Promise.all([get('DJP_Realisasi_Homepass!A2:D'), get('DJP_Plan_Homepass!A2:D')]);
  const pick = vr => { const m = {}; for (const r of ((vr && vr.values) || [])) { const t = normTgl(r[0]), h = String(r[3] || '').trim(); if (t && h && (!m[h] || m[h] < t)) m[h] = t; } return m; };
  // rincian plan per tanggal: { tgl: { SF: [[odp, hp], ...] } } — untuk unduh ulang file yang sama
  const byTgl = {};
  for (const r of ((pr && pr.values) || [])) { const t = normTgl(r[0]), sf = String(r[1] || '').trim(), h = String(r[3] || '').trim(); if (!t || !sf || !h) continue;
    ((byTgl[t] = byTgl[t] || {})[sf] = byTgl[t][sf] || []).push([String(r[2] || '').trim(), h]); }
  return { visited: pick(vr), planned: pick(pr), byTgl };
}
async function getHpHist() {
  if (!_hp || Date.now() - _hpTs > TTL_MS) {
    if (!_hpInflight) _hpInflight = loadHp().then(v => { _hp = v; _hpTs = Date.now(); }).finally(() => { _hpInflight = null; });
    await _hpInflight;
  }
  const tgl = arguments[0];
  return { ok: true, visited: _hp.visited, planned: _hp.planned, plan: tgl ? (_hp.byTgl[tgl] || {}) : undefined };
}
// cache dibuang setelah ada simpan/hapus agar unduh berikutnya membaca catatan terbaru
function resetHpHist() { _hp = null; _hpTs = 0; }

// ── Program insentif: jumlah homepass yang divisit per SF dalam satu bulan ('YYYY-MM') → { ok, bulan, data:{SF: n} } ──
// dihitung unik per tanggal + homepass, dari DJP_Realisasi_Homepass
async function getHpVisitSf(bulan, awal, akhir) {   // awal/akhir 'YYYY-MM-DD' (opsional) menggantikan bulan
  const sheets = google.sheets({ version: 'v4', auth: process.env.SHEETS_API_KEY });
  const get = range => sheets.spreadsheets.values.get({ spreadsheetId: PLAN_SHEET_ID, range,
    valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER' }).then(x => x.data).catch(() => null);
  const [r, pr] = await Promise.all([get('DJP_Realisasi_Homepass!A2:D'), awal && akhir ? get('DJP_Plan_Homepass!A2:D') : null]);
  const seen = new Set(), data = {}, vis = new Set();
  for (const row of ((r && r.values) || [])) {
    const t = normTgl(row[0]), sf = String(row[1] || '').trim(), h = String(row[3] || '').trim();
    if (!t || !sf || !h) continue;
    if (awal && akhir ? (t < awal || t > akhir) : !t.startsWith(bulan)) continue;
    const k = t + '|' + sf + '|' + h; if (seen.has(k)) continue; seen.add(k);
    data[sf] = (data[sf] || 0) + 1; vis.add(k);
  }
  // plan homepass di rentang yang sama: plan[sf] = jumlah homepass diplan, hit[sf] = yang divisit pada tanggal plan-nya (tanggal + SF + homepass sama)
  const plan = {}, hit = {}, ps = new Set();
  for (const row of ((pr && pr.values) || [])) {
    const t = normTgl(row[0]), sf = String(row[1] || '').trim(), h = String(row[3] || '').trim();
    if (!t || !sf || !h || t < awal || t > akhir) continue;
    const k = t + '|' + sf + '|' + h; if (ps.has(k)) continue; ps.add(k);
    plan[sf] = (plan[sf] || 0) + 1; if (vis.has(k)) hit[sf] = (hit[sf] || 0) + 1;
  }
  return { ok: true, bulan, awal: awal || '', akhir: akhir || '', data, plan, hit };
}

module.exports = { getHpVisitSf, getDaily, getOdpList, getPlanTgl, getHpHist, getPlanHist, resetHpHist, getPlanMonth, getRealMonth, normTgl };
