// ══════════════════════════════════════════════════════════════
//  Validasi wilayah order — file order (xlsx/csv) dengan latitude & longitude
//  → kabupaten, kecamatan, desa dari batas desa se-Lampung (mesin yang sama
//  dengan Konversi ODP: kodpBuildIndex / kodpLocate). Semua di browser.
// ══════════════════════════════════════════════════════════════

let _vordRows = null, _vordHasil = null, _vordFile = null;

const VORD_LAT = ['LATITUDE', 'LAT', 'LINTANG', 'GPS LATITUDE', 'LATITUDE PELANGGAN'];
const VORD_LNG = ['LONGITUDE', 'LONG', 'LNG', 'LON', 'BUJUR', 'GPS LONGITUDE', 'LONGITUDE PELANGGAN'];
const VORD_KAB = ['KABUPATEN', 'KABUPATEN KOTA', 'KAB', 'KAB/KOTA', 'KABUPATEN/KOTA', 'KOTA', 'KABUPATEN_KOTA'];
const VORD_KEC = ['KECAMATAN', 'KEC'];
const VORD_DESA = ['DESA', 'KELURAHAN', 'DESA/KELURAHAN', 'DESA KELURAHAN', 'KEL', 'DESA_KELURAHAN'];

function vordNorm(s) {
  return String(s || '').toUpperCase().replace(/^(KAB(UPATEN)?|KOTA|KEC(AMATAN)?|DESA|KEL(URAHAN)?|PEKON|KAMPUNG|TIYUH)\.?\s+/, '')
    .replace(/[^A-Z0-9]/g, '');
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
        let wb;
        if (/\.(csv|txt)$/i.test(_vordFile.name)) {
          const txt = await _vordFile.text(), head = txt.split(/\r?\n/)[0] || '';
          const sep = ['\t', '|', ';', ','].reduce((b, c) => head.split(c).length > head.split(b).length ? c : b, ',');
          wb = XLSX.read(txt, { type: 'string', FS: sep, raw: true });
        } else wb = XLSX.read(await _vordFile.arrayBuffer(), { type: 'array' });
        _vordRows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '', raw: true });
        if (!_vordRows.length) throw new Error('Sheet pertama kosong');
        this.kolom = Object.keys(_vordRows[0]);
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
        const n = { total: _vordRows.length, cocok: 0, bedaKab: 0, bedaKec: 0, bedaDesa: 0, gagal: 0, tanpaBanding: 0, terdekat: 0 };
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
            const beda = [];
            if (this.kKab && vordNorm(r[this.kKab]) !== vordNorm(w.kab)) beda.push('kabupaten');
            if (this.kKec && vordNorm(r[this.kKec]) !== vordNorm(w.kec)) beda.push('kecamatan');
            if (this.kDesa && vordNorm(r[this.kDesa]) !== vordNorm(w.desa)) beda.push('desa');
            if (!beda.length) { status = 'Cocok'; n.cocok++; }
            else {
              status = 'Beda ' + beda[0];
              if (beda[0] === 'kabupaten') n.bedaKab++; else if (beda[0] === 'kecamatan') n.bedaKec++; else n.bedaDesa++;
              catatan = [catatan, 'Data di file: ' + [this.kKab && r[this.kKab], this.kKec && r[this.kKec], this.kDesa && r[this.kDesa]].filter(Boolean).join(' / ')].filter(Boolean).join('; ');
            }
          }
          return { ...r, 'Kabupaten (hasil koordinat)': w ? w.kab : '', 'Kecamatan (hasil koordinat)': w ? w.kec : '', 'Desa (hasil koordinat)': w ? w.desa : '',
            'Cluster (hasil koordinat)': w ? kodpCluster(w.kab) : '', 'Status validasi': status, 'Catatan validasi': catatan };
        });
        _vordHasil = out;
        const contoh = out.filter(o => /^Beda|Koordinat/.test(o['Status validasi'])).slice(0, 20).map(o => ({
          status: o['Status validasi'],
          file: [this.kKab && o[this.kKab], this.kKec && o[this.kKec], this.kDesa && o[this.kDesa]].filter(Boolean).join(' / ') || '–',
          hasil: [o['Kabupaten (hasil koordinat)'], o['Kecamatan (hasil koordinat)'], o['Desa (hasil koordinat)']].filter(Boolean).join(' / ') || '–' }));
        this.hasil = { ...n, adaBanding, contoh, detik: ((performance.now() - t0) / 1000).toFixed(1) };
        this.status = '';
      } catch (err) { this.status = '❌ ' + err.message; }
      this.busy = false;
    },

    async unduh() {
      if (!_vordHasil) return;
      const XLSX = await this._lib('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js', 'XLSX');
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(_vordHasil), 'Hasil validasi');
      const nama = (_vordFile ? _vordFile.name.replace(/\.[^.]+$/, '') : 'order') + ' - validasi wilayah.xlsx';
      XLSX.writeFile(wb, nama);
    },
  };
}
