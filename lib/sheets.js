// ================================================================
//  Google Sheets helper – baca data via API v4 dengan API Key
//  Spreadsheet harus di-set public "Anyone with link can view"
// ================================================================

const { google } = require('googleapis');

const SHEET_ID  = '1IhU91CyYKQRDLysUYgpPn258ieoADixO30Cl5YS3YeM';
const API_KEY   = process.env.SHEETS_API_KEY;
const TIMEZONE  = 'Asia/Jakarta';

// Index kolom dalam range CE2:DV (0-based dari CE=0; DU=42 kec, DV=43 desa)
// Periode (tahun-bulan) diambil dari kolom Tanggal yyyymmdd, BUKAN dari kolom Bulan
// (CK/CN/CQ hanya berisi angka bulan tanpa tahun → tercampur antar tahun).
const IDX_DATE_IO = 29; // DH  yyyymmdd
const IDX_DATE_RE = 30; // DI
const IDX_DATE_PS = 31; // DJ

// 'YYYYMMDD' → 'YYYY-MM' ('' bila tidak valid)
function ymdToPeriod(v) {
  const s = String(v ?? '').trim();
  // Abaikan tanggal kosong ala Excel (18991230) dan nilai di luar 2000–2099
  return /^20\d{2}(0[1-9]|1[0-2])\d{2}$/.test(s) ? s.slice(0, 4) + '-' + s.slice(4, 6) : '';
}
// Terima 'YYYY-MM' atau angka bulan lama ('11') → 'YYYY-MM' (tahun berjalan WIB)
function normPeriod(b) {
  const s = String(b || '').trim();
  if (/^\d{4}-\d{2}$/.test(s)) return s;
  if (/^\d{1,2}$/.test(s)) {
    const y = new Date(Date.now() + 7 * 3600e3).getUTCFullYear();
    return y + '-' + s.padStart(2, '0');
  }
  return '';
}
function prevPeriod(p) {
  const y = parseInt(p.slice(0, 4)), m = parseInt(p.slice(5, 7));
  return m === 1 ? (y - 1) + '-12' : y + '-' + String(m - 1).padStart(2, '0');
}

const sheets = google.sheets({ version: 'v4', auth: API_KEY });

// ── In-memory cache sederhana (per instance Vercel, ~15 menit) ──
const _cache = new Map();
const CACHE_TTL_MS      = 10 * 60 * 1000;  // 10 menit data
const CACHE_TTL_BULAN_MS = 60 * 60 * 1000; // 1 jam list bulan

function cacheGet(key) {
  const entry = _cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > entry.ttl) { _cache.delete(key); return null; }
  return entry.data;
}

function cacheSet(key, data, ttlMs) {
  _cache.set(key, { data, ts: Date.now(), ttl: ttlMs });
}

// ── Format tanggal ke yyyy-MM-dd (WIB) ──────────────────────────
function fmtDate(val) {
  if (!val) return val;
  // Sheets API mengembalikan tanggal sebagai string "2026-10-01" atau serial
  // Bila sudah string dd/mm/yyyy atau yyyy-mm-dd → kembalikan apa adanya
  if (typeof val === 'string') return val;
  // Bila Date object
  if (val instanceof Date) {
    const d = new Date(val.toLocaleString('en-US', { timeZone: TIMEZONE }));
    const y = d.getFullYear();
    const m = String(d.getMonth()+1).padStart(2,'0');
    const dd = String(d.getDate()).padStart(2,'0');
    return `${y}-${m}-${dd}`;
  }
  return val;
}

// ── Baca satu range dari Google Sheets ──────────────────────────
async function readRange(sheetName, range) {
  const fullRange = `${sheetName}!${range}`;
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: fullRange,
    valueRenderOption: 'UNFORMATTED_VALUE',
    dateTimeRenderOption: 'FORMATTED_STRING',
  });
  return res.data.values || [];
}

// ── getRawSheet: baca sheet + filter bulan ────────────────────
async function getRawSheet(sheetName, range, filterBulan) {
  const values = await readRange(sheetName, range);

  const isBulanIni = (sheetName === 'Bulan_Ini' && filterBulan !== '');
  const cleaned = [];

  for (const row of values) {
    // Pad row ke panjang yg cukup
    while (row.length < 44) row.push('');

    const hasData = row.some(cell => cell !== '' && cell !== null && cell !== undefined);
    if (!hasData) continue;

    if (isBulanIni) {
      const pIO = ymdToPeriod(row[IDX_DATE_IO]);
      const pRE = ymdToPeriod(row[IDX_DATE_RE]);
      const pPS = ymdToPeriod(row[IDX_DATE_PS]);
      if (pIO !== filterBulan && pRE !== filterBulan && pPS !== filterBulan) continue;
    }

    const cleanRow = row.map(cell => fmtDate(cell));
    cleaned.push(cleanRow);
  }

  return {
    ok: true,
    sheet: sheetName,
    range,
    bulan: filterBulan || 'all',
    rows: cleaned.length,
    data: cleaned,
    updatedAt: new Date().toISOString(),
  };
}

// ── getRawSheetCached ─────────────────────────────────────────
async function getRawSheetCached(sheetName, range, filterBulan) {
  const key = `sheet_${sheetName.replace(/\s/g,'_')}_${filterBulan||'all'}`;
  const cached = cacheGet(key);
  if (cached) return { ...cached, _fromCache: true };

  const result = await getRawSheet(sheetName, range, filterBulan);
  if (result.ok) cacheSet(key, result, CACHE_TTL_MS);
  return result;
}

// ── getListBulan: daftar periode 'YYYY-MM' yang punya data ──────
async function getListBulan() {
  const key = 'list_bulan_v2';
  const cached = cacheGet(key);
  if (cached) return { ...cached, _fromCache: true };

  // DH:DJ = Tanggal IO/RE/PS (yyyymmdd)
  const values = await readRange('Bulan_Ini', 'DH2:DJ');
  const set = new Set();
  for (const row of values) for (const v of row) { const p = ymdToPeriod(v); if (p) set.add(p); }

  const result = { ok: true, bulan: [...set].sort(), updatedAt: new Date().toISOString() };
  cacheSet(key, result, CACHE_TTL_BULAN_MS);
  return result;
}

// ── getTargetData: baca sheet Target (KABUPATEN | PS | BULAN | IO) ─────────
// Baris dengan BULAN kosong = target default semua bulan; baris dengan BULAN terisi
// (2026-12, 202612, 12/2026, atau tanggal di bulan itu) menimpa default untuk bulan itu.
// IO kosong → PS × 1,44 (aturan lama). RE selalu PS × 1,2.
function targetBulanKey(v) {
  const s = String(v || '').trim(); if (!s) return '';
  let m;
  if ((m = s.match(/^(\d{4})[-\/.]?(\d{1,2})$/))) return m[1] + '-' + m[2].padStart(2, '0');          // 2026-12, 202612
  if ((m = s.match(/^(\d{1,2})[-\/.](\d{4})$/))) return m[2] + '-' + m[1].padStart(2, '0');          // 12/2026
  if ((m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/))) return m[3] + '-' + m[1].padStart(2, '0'); // 12/1/2026 (bulan/tanggal/tahun)
  if ((m = s.match(/^(\d{4})-(\d{2})-\d{2}/))) return m[1] + '-' + m[2];                              // 2026-12-01
  return 'TIDAK-DIKENAL';
}
async function getTargetData(bulanParam) {
  const bulan = normPeriod(bulanParam);
  const cacheKey = 'target_rows';
  let rows;
  const cached = _cache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 600000) rows = cached.data;
  else {
    const res = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: 'Target!A2:D' });
    rows = res.data.values || [];
    _cache.set(cacheKey, { data: rows, ts: Date.now() });
  }
  const def = {}, bln = {};
  for (const row of rows) {
    const kab = (row[0] || '').toString().trim().toUpperCase(); if (!kab) continue;
    const ps = parseFloat(String(row[1] || '').replace(',', '.')) || 0;
    const ioIsi = parseFloat(String(row[3] || '').replace(',', '.')) || 0;
    const t = { ps, re: Math.round(ps * 1.2), io: ioIsi > 0 ? Math.round(ioIsi) : Math.round(ps * 1.44) };
    const k = targetBulanKey(row[2]);
    if (!k) def[kab] = t; else if (k === bulan) bln[kab] = t;
  }
  const targets = Object.assign({}, def, bln);
  return { ok: true, bulan, targets, khususBulan: Object.keys(bln), updatedAt: new Date().toISOString() };
}

// ── getAllData: combined endpoint ─────────────────────────────
async function getAllData(bulanParam) {
  const bulan     = normPeriod(bulanParam);
  const bulanLalu = bulan ? prevPeriod(bulan) : '';   // Jan 2027 → Des 2026

  const [bulanIni, bulanPrev, updateSf, listBulan, target] = await Promise.all([
    getRawSheetCached('Bulan_Ini', 'CE2:DV', bulan),
    bulanLalu ? getRawSheetCached('Bulan_Ini', 'CE2:DV', bulanLalu) : Promise.resolve({ ok:true, data:[], rows:0 }),
    getRawSheetCached('Update SF', 'A2:AG', ''),
    getListBulan(),
    getTargetData(bulan),
  ]);

  return {
    ok: true,
    bulan,
    bulanLalu,
    bulanIni,
    bulanPrev,
    updateSf,
    listBulan,
    target,
    updatedAt: new Date().toISOString(),
  };
}

// ── ARPU per desa: rata-rata price_package (kolom O) semua order yang ada di Bulan_Ini ──
// Kunci: KEC|DESA (huruf besar, hanya A-Z0-9) dari kolom Validasi Kec/Desa (DU/DV).
async function getArpuDesa() {
  const key = 'arpu_desa';
  const hit = cacheGet(key); if (hit) return hit;
  const [price, loc] = await Promise.all([readRange('Bulan_Ini', 'O2:O'), readRange('Bulan_Ini', 'DU2:DV')]);
  const N = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const agg = {};
  const n = Math.max(price.length, loc.length);
  for (let i = 0; i < n; i++) {
    const p = Number((price[i] || [])[0]); const l = loc[i] || [];
    if (!(p > 0) || !l[1]) continue;
    const k = N(l[0]) + '|' + N(l[1]);
    const a = agg[k] = agg[k] || { s: 0, n: 0 }; a.s += p; a.n++;
  }
  const data = {};
  Object.entries(agg).forEach(([k, a]) => { data[k] = { arpu: Math.round(a.s / a.n), n: a.n }; });
  const out = { ok: true, data, updatedAt: new Date().toISOString() };
  cacheSet(key, out, CACHE_TTL_BULAN_MS);
  return out;
}

// ── Matriks desa: Input Order & Put In Service per desa, 3 bulan penuh sebelum periode ──
// Dipakai rumus kategori desa (Prioritas/Strategis/Cadangan/Skip). Hanya order "Unik".
// Kolom (0-based dari CE): VAL_IO 5, VAL_PS 11, DATE_IO 29 (DH), DATE_PS 31 (DJ), DEDUP 37 (DP), KEC 42 (DU), DESA 43 (DV)
async function getMatriksDesa(periode) {
  const p = String(periode || '').replace(/[^0-9]/g, '').slice(0, 6);
  const now = new Date(Date.now() + 7 * 3600e3);
  let y = +(p.slice(0, 4) || now.getUTCFullYear()), m = +(p.slice(4, 6) || now.getUTCMonth() + 1);
  const months = [];
  for (let i = 0; i < 3; i++) { m--; if (m < 1) { m = 12; y--; } months.push(String(y) + String(m).padStart(2, '0')); }
  const key = 'matriks_desa_' + months.join('_');
  const hit = cacheGet(key); if (hit) return hit;
  const rows = await readRange('Bulan_Ini', 'CE2:DV');
  const N = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const ok = new Set(months), data = {};
  for (const r of rows) {
    if (String(r[37] || '').trim() !== 'Unik') continue;
    const kec = r[42], desa = r[43]; if (!desa) continue;
    const k = N(kec) + '|' + N(desa);
    const io = String(r[5] || '').trim() && ok.has(String(r[29] || '').slice(0, 6));
    const ps = String(r[11] || '').trim() && ok.has(String(r[31] || '').slice(0, 6));
    if (!io && !ps) continue;
    const d = data[k] = data[k] || { io: 0, ps: 0 };
    if (io) d.io++; if (ps) d.ps++;
  }
  const out = { ok: true, months, data, updatedAt: new Date().toISOString() };
  cacheSet(key, out, CACHE_TTL_MS);
  return out;
}

module.exports = { getRawSheetCached, getListBulan, getAllData, getTargetData, normPeriod, getArpuDesa, getMatriksDesa };
