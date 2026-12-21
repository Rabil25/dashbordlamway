// ══════════════════════════════════════════════════════════════
//  Validasi wilayah order — file order (xlsx/csv) dengan latitude & longitude
//  → kabupaten, kecamatan, desa dari batas desa se-Lampung (mesin yang sama
//  dengan Konversi ODP: kodpBuildIndex / kodpLocate). Semua di browser.
// ══════════════════════════════════════════════════════════════

let _vordRows = null, _vordHasil = null, _vordFile = null, _vordSrc = null;
const VORD_WOK = [
  ['WOK Lampung Barat - Way Kanan', ['LAMPUNG BARAT', 'WAY KANAN']],
  ['WOK Kota Bandar Lampung', ['BANDAR LAMPUNG']],
  ['WOK Lampung Tengah', ['METRO', 'PRINGSEWU', 'TULANG BAWANG']],
];
const VORD_BARU = ['Kabupaten (hasil koordinat)', 'Kecamatan (hasil koordinat)', 'Desa (hasil koordinat)', 'Cluster (hasil koordinat)', 'Status validasi', 'Catatan validasi'];

// Pecah teks CSV jadi rekaman mentah (tanda kutip dihormati, baris dalam kutip tidak dipotong).
// Hasil: { eol, recs: [{ raw, f: [kolom…] }] } — raw dipakai apa adanya saat unduh supaya format asli tidak berubah.
function vordCsvSplit(txt, sep) {
  if (txt.charCodeAt(0) === 0xFEFF) txt = txt.slice(1);
  const eol = txt.includes('\r\n') ? '\r\n' : '\n', recs = [];
  let i = 0, start = 0, f = [], cur = '', q = false;
  const n = txt.length;
  const endRec = end => { f.push(cur); recs.push({ raw: txt.slice(start, end), f }); f = []; cur = ''; };
  while (i < n) {
    const ch = txt[i];
    if (q) {
      if (ch === '"') { if (txt[i + 1] === '"') { cur += '"'; i += 2; continue; } q = false; i++; continue; }
      cur += ch; i++; continue;
    }
    if (ch === '"' && cur === '') { q = true; i++; continue; }
    if (ch === sep) { f.push(cur); cur = ''; i++; continue; }
    if (ch === '\r' && txt[i + 1] === '\n') { endRec(i); i += 2; start = i; continue; }
    if (ch === '\n') { endRec(i); i++; start = i; continue; }
    cur += ch; i++;
  }
  if (start < n) endRec(n);
  return { eol, recs };
}
function vordCsvCell(v, sep) {
  const s = String(v == null ? '' : v);
  return (s.includes(sep) || s.includes('"') || /[\r\n]/.test(s)) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

const VORD_LAT = ['LATITUDE', 'LAT', 'LINTANG', 'GPS LATITUDE', 'LATITUDE PELANGGAN'];
const VORD_LNG = ['LONGITUDE', 'LONG', 'LNG', 'LON', 'BUJUR', 'GPS LONGITUDE', 'LONGITUDE PELANGGAN'];
const VORD_KAB = ['KABUPATEN', 'KABUPATEN KOTA', 'KAB', 'KAB/KOTA', 'KABUPATEN/KOTA', 'KOTA', 'KABUPATEN_KOTA', 'KAB ADM', 'KABUPATEN ADM'];
const VORD_KEC = ['KECAMATAN', 'KEC', 'KEC ADM', 'KECAMATAN ADM'];
const VORD_DESA = ['DESA', 'KELURAHAN', 'DESA/KELURAHAN', 'DESA KELURAHAN', 'KEL', 'DESA_KELURAHAN', 'DESA ADM', 'KELURAHAN ADM'];

// awalan dibuang per tingkat ("Kota" tidak dibuang: Kota Bandar Lampung / Kota Metro; desa bisa bernama "Kota Karang")
const VORD_AWAL = { kab: /^KAB(UPATEN)?\.?\s+/, kec: /^KEC(AMATAN)?\.?\s+/, desa: /^(DESA|KEL(URAHAN)?|PEKON|KAMPUNG|TIYUH)\.?\s+/ };
function vordNorm(s, lv) {
  return String(s || '').toUpperCase().trim().replace(VORD_AWAL[lv], '').replace(/[^A-Z0-9]/g, '');
}
function vordNum(v) {
  if (v == null || v === '') return NaN;
  if (typeof v === 'number') return v;
  return parseFloat(String(v).trim().replace(',', '.'));
}

function validasiOrderData() {
  return {
    adaFile: false, busy: false, status: '', hasil: null, kolom: [], kLat: '', kLng: '', kKab: '', kKec: '', kDesa: '',

    async _lib(url, name) {
      if (window[name]) return window[name];
      await new Promise((ok, no) => { const s = document.createElement('script'); s.src = url; s.onload = ok; s.onerror = () => no(new Error('Gagal memuat ' + url)); document.head.appendChild(s); });
      return window[name];
    },
    async _index() {
      if (_kodpIdx) return _kodpIdx;
      const tj = await this._lib('https://cdn.jsdelivr.net/npm/topojson-client@3/dist/topojson-client.min.js', 'topojson');
      this.status = 'Memuat batas desa se-Lampung (sekali saja, ± 3 MB)…';
      const topo = await fetch(KODP_GEO).then(r => { if (!r.ok) throw new Error('Batas desa tidak ditemukan'); return r.json(); });
      _kodpIdx = kodpBuildIndex(topo, tj.feature);
      return _kodpIdx;
    },

    async pilih(e) {
      _vordFile = e.target.files[0] || null; _vordRows = null; _vordHasil = null;
      this.adaFile = false; this.hasil = null; this.kolom = []; this.status = '';
      if (!_vordFile) return;
      try {
        this.status = 'Membaca file…';
        const XLSX = await this._lib('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js', 'XLSX');
        if (/\.(csv|txt)$/i.test(_vordFile.name)) {
          const txt = await _vordFile.text(), head = txt.replace(/^\uFEFF/, '').split(/\r?\n/)[0] || '';
          const sep = ['\t', '|', ';', ','].reduce((b, c) => head.split(c).length > head.split(b).length ? c : b, ',');
          const { eol, recs } = vordCsvSplit(txt, sep);
          if (recs.length < 2) throw new Error('File kosong atau hanya berisi judul kolom');
          const hd = recs[0].f.map((h, i) => h.trim() || 'Kolom ' + (i + 1));
          const data = recs.slice(1).filter(r => r.raw.trim() !== '');
          _vordRows = data.map(r => { const o = {}; hd.forEach((h, i) => { o[h] = r.f[i] == null ? '' : r.f[i]; }); return o; });
          _vordSrc = { type: 'csv', sep, eol, bom: txt.charCodeAt(0) === 0xFEFF, headRaw: recs[0].raw, recs: data.map(r => r.raw) };
          this.kolom = hd;
        } else {
          const wb = XLSX.read(await _vordFile.arrayBuffer(), { type: 'array', cellNF: true, cellDates: false });
          const ws = wb.Sheets[wb.SheetNames[0]];
          if (!ws['!ref']) throw new Error('Sheet pertama kosong');
          const rg = XLSX.utils.decode_range(ws['!ref']);
          const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: true, blankrows: true });
          const hd = (aoa[0] || []).map((h, i) => String(h).trim() || 'Kolom ' + (i + 1));
          const idx = [];   // nomor baris sheet untuk tiap baris data
          _vordRows = [];
          aoa.slice(1).forEach((r, i) => { if (!r.some(v => String(v).trim() !== '')) return; const o = {}; hd.forEach((h, j) => { o[h] = r[j] == null ? '' : r[j]; }); _vordRows.push(o); idx.push(rg.s.r + 1 + i); });
          _vordSrc = { type: 'xlsx', wb, ws, rg, idx };
          this.kolom = hd;
        }
        if (!_vordRows.length) throw new Error('Tidak ada baris data');
        const cari = list => this.kolom.find(k => list.includes(k.trim().toUpperCase().replace(/_/g, ' '))) || this.kolom.find(k => list.includes(k.trim().toUpperCase())) || '';
        this.kLat = cari(VORD_LAT); this.kLng = cari(VORD_LNG);
        this.kKab = cari(VORD_KAB); this.kKec = cari(VORD_KEC); this.kDesa = cari(VORD_DESA);
        this.adaFile = true;
        this.status = `${_vordRows.length.toLocaleString('id')} baris terbaca.` + (this.kLat && this.kLng ? '' : ' Pilih kolom latitude dan longitude di bawah.');
      } catch (err) { this.status = '❌ ' + err.message; }
    },

    async proses() {
      if (!_vordRows || !this.kLat || !this.kLng) { this.status = 'Pilih kolom latitude dan longitude dulu.'; return; }
      this.busy = true; this.hasil = null;
      try {
        const idx = await this._index();
        this.status = `Mencocokkan ${_vordRows.length.toLocaleString('id')} baris ke batas desa…`;
        await new Promise(r => setTimeout(r, 30));
        const t0 = performance.now();
        const n = { total: _vordRows.length, cocok: 0, bedaKab: 0, bedaKec: 0, bedaDesa: 0, gagal: 0, tanpaBanding: 0, terdekat: 0, kosong: 0 };
        const adaBanding = !!(this.kKab || this.kKec || this.kDesa);
        const out = _vordRows.map(r => {
          const lat = vordNum(r[this.kLat]), lng = vordNum(r[this.kLng]);
          let w = null, status = '', catatan = '';
          if (isNaN(lat) || isNaN(lng)) { status = 'Koordinat kosong atau salah'; }
          else if (!(lat > -7 && lat < -3 && lng > 103 && lng < 107)) { status = 'Koordinat di luar Lampung'; catatan = 'Cek apakah latitude dan longitude tertukar'; }
          else {
            w = kodpLocate(idx, lng, lat);
            if (!w) status = 'Koordinat di luar batas desa Lampung';
            else if (w.jarak) { catatan = `Titik di luar batas desa, diambil desa terdekat (${w.jarak} meter)`; n.terdekat++; }
          }
          if (!w) n.gagal++;
          else if (!adaBanding) { status = 'Wilayah ditemukan'; n.tanpaBanding++; }
          else {
            const beda = [], isi = [];
            [['kKab', 'kab', 'kabupaten'], ['kKec', 'kec', 'kecamatan'], ['kDesa', 'desa', 'desa']].forEach(([k, lv, nm]) => {
              if (!this[k]) return;
              const f = vordNorm(r[this[k]], lv); if (!f || f === 'NULL' || f === 'NAN') return;   // kosong di file: tidak dibandingkan
              isi.push(nm); if (f !== vordNorm(w[lv], lv)) beda.push(nm);
            });
            if (!isi.length) { status = 'Wilayah di file kosong'; n.kosong++; }
            else if (!beda.length) { status = 'Cocok'; n.cocok++; }
            else {
              status = 'Beda ' + beda[0];
              if (beda[0] === 'kabupaten') n.bedaKab++; else if (beda[0] === 'kecamatan') n.bedaKec++; else n.bedaDesa++;
              catatan = [catatan, 'Data di file: ' + [this.kKab && r[this.kKab], this.kKec && r[this.kKec], this.kDesa && r[this.kDesa]].filter(Boolean).join(' / ')].filter(Boolean).join('; ');
            }
          }
          return { 'Kabupaten (hasil koordinat)': w ? w.kab : '', 'Kecamatan (hasil koordinat)': w ? w.kec : '', 'Desa (hasil koordinat)': w ? w.desa : '',
            'Cluster (hasil koordinat)': w ? kodpCluster(w.kab) : '', 'Status validasi': status, 'Catatan validasi': catatan };
        });
        _vordHasil = out;
        const contoh = [];
        out.forEach((o, i) => {
          if (contoh.length >= 20 || !/^Beda|Koordinat/.test(o['Status validasi'])) return;
          const r = _vordRows[i];
          contoh.push({ status: o['Status validasi'],
            file: [this.kKab && r[this.kKab], this.kKec && r[this.kKec], this.kDesa && r[this.kDesa]].filter(Boolean).join(' / ') || '–',
            hasil: [o['Kabupaten (hasil koordinat)'], o['Kecamatan (hasil koordinat)'], o['Desa (hasil koordinat)']].filter(Boolean).join(' / ') || '–' });
        });
        this.hasil = { ...n, adaBanding, contoh, detik: ((performance.now() - t0) / 1000).toFixed(1) };
        this.status = '';
      } catch (err) { this.status = '❌ ' + err.message; }
      this.busy = false;
    },

    // Excel 4 sheet: Semua + per WOK (dikelompokkan dari cluster hasil koordinat)
    async unduhWok() {
      if (!_vordHasil) return;
      const XLSX = await this._lib('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js', 'XLSX');
      const hd = this.kolom, baru = o => VORD_BARU.map(k => o[k]);
      // kolom asli untuk sheet WOK: sampai no_handphone_mask (kolom CA di file KPRO); bila tidak ada, semua kecuali kolom *_adm
      const cut = hd.findIndex(k => k.trim().toLowerCase() === 'no_handphone_mask');
      const asli = cut >= 0 ? hd.slice(0, cut + 1) : hd.filter(k => !/_adm$/i.test(k.trim()));
      const wb = XLSX.utils.book_new();
      const semua = [[...hd, ...VORD_BARU]].concat(_vordRows.map((r, i) => [...hd.map(k => r[k]), ...baru(_vordHasil[i])]));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(semua), 'Semua');
      const H4 = VORD_BARU.slice(0, 4);
      VORD_WOK.forEach(([nama, cls]) => {
        const aoa = [[...asli, ...H4]];
        _vordRows.forEach((r, i) => { const o = _vordHasil[i]; if (cls.includes(o['Cluster (hasil koordinat)'])) aoa.push([...asli.map(k => r[k]), ...H4.map(k => o[k])]); });
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), nama);
      });
      XLSX.writeFile(wb, (_vordFile ? _vordFile.name.replace(/\.[^.]+$/, '') : 'order') + ' - validasi wilayah per WOK.xlsx', { compression: true, bookSST: true });
    },

    async unduh() {
      if (!_vordHasil || !_vordSrc) return;
      const dasar = _vordFile ? _vordFile.name.replace(/\.[^.]+$/, '') : 'order';
      const baru = o => VORD_BARU.map(k => o[k]);
      if (_vordSrc.type === 'csv') {
        // baris asli disalin apa adanya; kolom hasil validasi ditempel di ujung kanan
        const S = _vordSrc, c = v => vordCsvCell(v, S.sep);
        const lines = [S.headRaw + S.sep + VORD_BARU.map(c).join(S.sep)]
          .concat(S.recs.map((raw, i) => raw + S.sep + baru(_vordHasil[i]).map(c).join(S.sep)));
        const blob = new Blob([(S.bom ? '\uFEFF' : '') + lines.join(S.eol) + S.eol], { type: 'text/csv;charset=utf-8' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = dasar + ' - validasi wilayah.csv'; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
        return;
      }
      // xlsx: sel asli tetap (angka, tanggal, format); kolom baru ditambahkan di kanan
      const XLSX = await this._lib('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js', 'XLSX');
      const { wb, ws, rg, idx } = _vordSrc, c0 = rg.e.c + 1;
      XLSX.utils.sheet_add_aoa(ws, [VORD_BARU], { origin: { r: rg.s.r, c: c0 } });
      _vordHasil.forEach((o, i) => XLSX.utils.sheet_add_aoa(ws, [baru(o).map(String)], { origin: { r: idx[i], c: c0 } }));
      XLSX.writeFile(wb, dasar + ' - validasi wilayah.xlsx', { compression: true });
      // kembalikan ukuran sheet supaya unduh ulang tidak menumpuk kolom
      for (let r = rg.s.r; r <= rg.e.r; r++) for (let k = 0; k < VORD_BARU.length; k++) delete ws[XLSX.utils.encode_cell({ r, c: c0 + k })];
      ws['!ref'] = XLSX.utils.encode_range(rg);
    },
  };
}
