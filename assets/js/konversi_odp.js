// ══════════════════════════════════════════════════════════════
//  Konversi ODP — file Excel ODP (se-Lampung) → odp.json
//  Kabupaten, kecamatan, desa ditentukan dari KOORDINAT ODP
//  dicocokkan ke batas desa (assets/geo/desa_lampung.topo.json),
//  bukan dari label di file Excel.
// ══════════════════════════════════════════════════════════════

const KODP_GEO = 'assets/geo/desa_lampung.topo.json';
const KODP_CELL = 0.02;     // ukuran kotak indeks (derajat, ± 2 km)
const KODP_NEAR = 0.003;    // titik di luar poligon: ambil desa terdekat bila ≤ ± 300 m

// ── Indeks batas desa ──
function kodpBuildIndex(topo, featureFn) {
  const fc = featureFn(topo, topo.objects[Object.keys(topo.objects)[0]]);
  const polys = [], grid = new Map();
  fc.features.forEach(f => {
    const g = f.geometry; if (!g) return;
    const parts = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    parts.forEach(p => p[0].forEach(([x, y]) => { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }));
    const id = polys.length;
    // ring disimpan sebagai Float64Array [x0,y0,x1,y1,…] → pengecekan jauh lebih cepat
    const flat = parts.map(p => p.map(r => { const a = new Float64Array(r.length * 2); r.forEach(([x, y], i) => { a[2 * i] = x; a[2 * i + 1] = y; }); return a; }));
    polys.push({ p: f.properties, parts: flat, bb: [x0, y0, x1, y1] });
    for (let i = Math.floor(x0 / KODP_CELL); i <= Math.floor(x1 / KODP_CELL); i++)
      for (let j = Math.floor(y0 / KODP_CELL); j <= Math.floor(y1 / KODP_CELL); j++) {
        const k = i + ':' + j; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(id);
      }
  });
  return { polys, grid };
}

function kodpInRing(x, y, r) {
  let ins = false; const n = r.length;
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
    const xi = r[i], yi = r[i + 1], xj = r[j], yj = r[j + 1];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) ins = !ins;
  }
  return ins;
}
function kodpInPoly(x, y, parts) {
  return parts.some(p => kodpInRing(x, y, p[0]) && !p.slice(1).some(h => kodpInRing(x, y, h)));
}
function kodpDist(x, y, parts) {
  let best = Infinity;
  parts.forEach(p => p.forEach(r => {
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      const ax = r[j], ay = r[j + 1], bx = r[i], by = r[i + 1], dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
      let t = L ? ((x - ax) * dx + (y - ay) * dy) / L : 0; t = Math.max(0, Math.min(1, t));
      const ex = ax + t * dx - x, ey = ay + t * dy - y, d = ex * ex + ey * ey;
      if (d < best) best = d;
    }
  }));
  return Math.sqrt(best);
}

// Hasil: { kab, kec, desa, jarak } (jarak meter bila diambil desa terdekat) atau null
function kodpLocate(idx, lng, lat) {
  const ci = Math.floor(lng / KODP_CELL), cj = Math.floor(lat / KODP_CELL);
  for (const id of (idx.grid.get(ci + ':' + cj) || [])) {
    const P = idx.polys[id], b = P.bb;
    if (lng < b[0] || lng > b[2] || lat < b[1] || lat > b[3]) continue;
    if (kodpInPoly(lng, lat, P.parts)) return { ...P.p, jarak: 0 };
  }
  let best = null, bd = KODP_NEAR;
  const seen = new Set();
  for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++)
    for (const id of (idx.grid.get((ci + di) + ':' + (cj + dj)) || [])) {
      if (seen.has(id)) continue; seen.add(id);
      const P = idx.polys[id], b = P.bb;
      if (lng < b[0] - bd || lng > b[2] + bd || lat < b[1] - bd || lat > b[3] + bd) continue;
      const d = kodpDist(lng, lat, P.parts); if (d < bd) { bd = d; best = P; }
    }
  return best ? { ...best.p, jarak: Math.round(bd * 111000) } : null;
}

// ── Baca baris Excel → baris odp.json + daftar yang perlu dicek ──
function kodpConvert(rows, idx) {
  const H = r => { const m = {}; Object.keys(r).forEach(k => { m[k.trim().toUpperCase()] = r[k]; }); return m; };
  const num = v => { if (v == null || v === '') return NaN; return typeof v === 'number' ? v : parseFloat(String(v).trim().replace(',', '.')); };
  const int = v => { const n = num(v); return isNaN(n) ? 0 : Math.round(n); };
  const out = [], cek = [], perKab = {}, nama = {}, kml = [], loc = [];
  rows.forEach(raw => { const r = H(raw); const o = String(r['ODP NAME'] || '').trim(); if (o) nama[o] = (nama[o] || 0) + 1; });
  rows.forEach((raw, i) => {
    const r = H(raw), odp = String(r['ODP NAME'] || '').trim();
    if (!odp) return;
    const lat = num(r['LATITUDE']), lng = num(r['LONGITUDE']);
    const catatan = [];
    let w = null;
    if (isNaN(lat) || isNaN(lng) || !(lat > -7 && lat < -3 && lng > 103 && lng < 107)) catatan.push('Koordinat kosong atau di luar Lampung');
    else { w = kodpLocate(idx, lng, lat); if (!w) catatan.push('Koordinat di luar batas desa Lampung'); else if (w.jarak) catatan.push(`Titik di luar batas desa, diambil desa terdekat (${w.jarak} meter)`); }
    const label = String(r['KABUPATEN KOTA'] || '').trim();
    if (w && label && label.toUpperCase().replace(/^KAB(UPATEN)?\.?\s*/, '') !== w.kab.toUpperCase())
      catatan.push(`Label kabupaten di file "${label}", lokasi koordinat di ${w.kab}`);
    if (nama[odp] > 1) catatan.push(`Kode ODP muncul ${nama[odp]} kali`);
    if (w) {
      loc.push({ i, odp, kab: w.kab, kec: w.kec, desa: w.desa });
      out.push({ odp, lat, lng, avai: int(r['AVAI']), used: int(r['USED']), occ: String(r['OCC 2'] || '').trim().toUpperCase(),
        cluster: String(r['TELKOMSEL CLUSTER'] || '').trim(), kab: w.kab, kec: w.kec, desa: w.desa,
        tahun_odp: int(r['TAHUN ODP']), bulan_odp: int(r['BULAN ODP']) });
      perKab[w.kab] = (perKab[w.kab] || 0) + 1;
      kml.push({ odp, lat, lng, occ: String(r['OCC 2'] || '').trim().toUpperCase(), avai: int(r['AVAI']), used: int(r['USED']),
        rsv: int(r['RSV']), rsk: int(r['RSK']), is: int(r['IS TOTAL']), bln: int(r['BULAN ODP']), thn: int(r['TAHUN ODP']),
        ket: String(r['ODP INFO'] || '').trim(), kab: w.kab, kec: w.kec, desa: w.desa });
    }
    if (catatan.length) cek.push({ 'Baris Excel': i + 2, 'ODP': odp, 'Latitude': isNaN(lat) ? '' : lat, 'Longitude': isNaN(lng) ? '' : lng,
      'Kabupaten (hasil koordinat)': w ? w.kab : '', 'Kecamatan (hasil koordinat)': w ? w.kec : '', 'Desa (hasil koordinat)': w ? w.desa : '',
      'Masuk odp.json': w ? 'Ya' : 'Tidak', 'Catatan': catatan.join('; ') });
  });
  return { out, cek, perKab, kml, loc };
}

// ── KML: folder per cluster, titik berwarna sesuai okupansi (OCC 2). ANOMALY diabaikan. ──
const KODP_WARNA = { BLACK: 'ff000000', GREEN: 'ff00ff00', YELLOW: 'ff00ffff', RED: 'ff0000ff' };
const KODP_CLUSTER = {
  'WAY KANAN': ['WAY KANAN', 'LAMPUNG UTARA'],
  'LAMPUNG BARAT': ['LAMPUNG BARAT', 'PESISIR BARAT', 'TANGGAMUS'],
  'BANDAR LAMPUNG': ['KOTA BANDAR LAMPUNG', 'LAMPUNG SELATAN'],
  'METRO': ['KOTA METRO', 'LAMPUNG TENGAH'],
  'PRINGSEWU': ['LAMPUNG TIMUR', 'PRINGSEWU', 'PESAWARAN'],
  'TULANG BAWANG': ['TULANG BAWANG', 'TULANG BAWANG BARAT'],
};
function kodpCluster(kab) { return Object.keys(KODP_CLUSTER).find(c => KODP_CLUSTER[c].includes(String(kab).toUpperCase())) || 'DI LUAR CLUSTER'; }
const KODP_URUT = [...Object.keys(KODP_CLUSTER), 'DI LUAR CLUSTER'];
function kodpKml(list, pilih) {
  const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const cl = kodpCluster;
  const style = (id, c) => `<Style id="${id}"><IconStyle><color>${c}</color><scale>1.3</scale><Icon><href>http://maps.google.com/mapfiles/kml/shapes/placemark_circle.png</href></Icon></IconStyle></Style>`;
  const grup = {};
  list.forEach(o => { if (!KODP_WARNA[o.occ]) return; if (pilih && !pilih.includes(cl(o.kab))) return; (grup[cl(o.kab)] = grup[cl(o.kab)] || []).push(o); });
  const urut = KODP_URUT.filter(c => grup[c]);
  const pm = (o, c) => {
    const f = [['ODP', o.odp], ['Cluster', c], ['Kabupaten', o.kab], ['Kecamatan', o.kec], ['Desa', o.desa], ['Okupansi', o.occ],
      ['Available', o.avai], ['Used', o.used], ['Reserve', o.rsv], ['Rusak', o.rsk], ['Total IS', o.is],
      ['Bulan/Tahun Go Live', o.bln && o.thn ? o.bln + '/' + o.thn : ''], ['Keterangan', o.ket]];
    return `<Placemark><name></name><description><![CDATA[${f.map(([k, v]) => `<b>${k}:</b> ${esc(v)}`).join('<br>')}]]></description>` +
      `<ExtendedData><Data name="descText"><value>${esc(f.map(([k, v]) => k + ': ' + v).join('\n'))}</value></Data></ExtendedData>` +
      `<styleUrl>#${o.occ}</styleUrl><Point><coordinates>${o.lng},${o.lat},0</coordinates></Point></Placemark>`;
  };
  return '<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document>' +
    Object.entries(KODP_WARNA).map(([k, c]) => style(k, c)).join('') +
    '<Folder><name>Legend (Okupansi Warna)</name>' + Object.keys(KODP_WARNA).map(k => `<Placemark><name>${k}</name><styleUrl>#${k}</styleUrl><Point><coordinates>0,0,0</coordinates></Point></Placemark>`).join('') + '</Folder>' +
    urut.map(c => `<Folder><name>${c}</name>` + grup[c].map(o => pm(o, c)).join('\n') + '</Folder>').join('\n') +
    '</Document></kml>';
}

if (typeof module !== 'undefined') module.exports = { kodpBuildIndex, kodpLocate, kodpConvert, kodpKml, kodpCluster };

// ── Halaman ──
// Data besar disimpan DI LUAR Alpine (supaya tidak diawasi Alpine → jauh lebih cepat)
const KODP_WOK_KU = ['LAMPUNG BARAT', 'WAY KANAN'];
function kodpTgl() { const t = new Date(); return String(t.getDate()).padStart(2, '0') + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + t.getFullYear(); }
let _kodpCsv = null;
let _kodpIdx = null, _kodpHasil = null, _kodpFile = null;

function konversiOdpData() {
  return {
    adaFile: false, status: '', busy: false, hasil: null, pilihCl: [],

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
    pilih(e) { _kodpFile = e.target.files[0] || null; this.adaFile = !!_kodpFile; this.hasil = null; _kodpHasil = null; this.status = ''; },
    async proses() {
      if (!_kodpFile) return;
      this.busy = true; this.hasil = null;
      try {
        const XLSX = await this._lib('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js', 'XLSX');
        const idx = await this._index();
        this.status = 'Membaca file Excel…';
        await new Promise(r => setTimeout(r, 30));
        let rows;
        _kodpCsv = null;
        if (/\.(csv|txt)$/i.test(_kodpFile.name)) {
          // CSV dibaca sendiri (jauh lebih cepat dari pustaka Excel untuk file ratusan ribu baris)
          const txt = await _kodpFile.text(), head = txt.replace(/^\uFEFF/, '').split(/\r?\n/)[0] || '';
          const sep = ['\t', '|', ';', ','].reduce((b, c) => head.split(c).length > head.split(b).length ? c : b, ',');
          const { eol, recs } = vordCsvSplit(txt, sep);
          const hd = (recs[0] ? recs[0].f : []).map(h => h.trim());
          const data = recs.slice(1).filter(r => r.raw.trim() !== '');
          rows = data.map(r => { const o = {}; hd.forEach((h, i) => { o[h] = r.f[i] == null ? '' : r.f[i]; }); return o; });
          _kodpCsv = { eol, headRaw: recs[0] ? recs[0].raw : '', recs: data.map(r => r.raw) };
        } else {
          const wb = XLSX.read(await _kodpFile.arrayBuffer(), { type: 'array' });
          rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
        }
        if (!rows.length || !('ODP NAME' in Object.fromEntries(Object.keys(rows[0]).map(k => [k.trim().toUpperCase(), 1]))))
          throw new Error('Kolom "ODP NAME" tidak ditemukan di sheet pertama');
        this.status = `Mencocokkan ${rows.length.toLocaleString('id')} ODP ke batas desa…`;
        await new Promise(r => setTimeout(r, 30));
        const t0 = performance.now();
        const h = kodpConvert(rows, idx);
        _kodpHasil = h;
        h.kabList = Object.entries(h.perKab).sort((a, b) => b[1] - a[1]);
        this.hasil = { detik: ((performance.now() - t0) / 1000).toFixed(1), total: rows.length,
          masuk: h.out.length, cek: h.cek.length, kabList: h.kabList, clList: (() => {
            const n = {}; h.kml.forEach(o => { if (KODP_WARNA[o.occ]) { const c = kodpCluster(o.kab); n[c] = (n[c] || 0) + 1; } });
            return KODP_URUT.filter(c => n[c]).map(c => [c, n[c]]); })() };
        this.pilihCl = this.hasil.clList.map(c => c[0]);
        this.status = '';
      } catch (e) { this.status = '❌ ' + e.message; }
      this.busy = false;
    },
    unduhJson() {
      const h = _kodpHasil; if (!h) return;
      const blob = new Blob([JSON.stringify({ updated: new Date().toISOString(), total: h.out.length, data: h.out })], { type: 'application/json' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'odp.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    },
    // CSV untuk Excel (pengaturan Indonesia): pemisah titik koma, UTF-8 dengan BOM, teks dikutip
    unduhCsv() {
      const h = _kodpHasil; if (!h) return;
      const q = v => { const t = v == null ? '' : String(v); return /[";\r\n]/.test(t) || /^\s|\s$/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
      const head = ['ODP', 'Latitude', 'Longitude', 'Port Tersedia', 'Port Terpakai', 'Okupansi', 'Cluster', 'Kabupaten', 'Kecamatan', 'Desa', 'Tahun ODP', 'Bulan ODP'];
      const rows = h.out.map(o => [o.odp, o.lat, o.lng, o.avai, o.used, o.occ, o.cluster, o.kab, o.kec, o.desa, o.tahun_odp, o.bulan_odp].map(q).join(';'));
      const blob = new Blob(['\ufeff' + [head.join(';')].concat(rows).join('\r\n')], { type: 'text/csv;charset=utf-8' });
      const t = new Date(), tgl = String(t.getDate()).padStart(2, '0') + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + t.getFullYear();
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'ODP_Lampung_' + tgl + '.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    },
    async unduhKmz() {
      const h = _kodpHasil; if (!h || !this.pilihCl.length) return;
      const JSZip = await this._lib('https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js', 'JSZip');
      const zip = new JSZip(); zip.file('doc.kml', kodpKml(h.kml, this.pilihCl));
      const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
      const t = new Date(), tgl = String(t.getDate()).padStart(2, '0') + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + t.getFullYear();
      const semua = this.pilihCl.length === this.hasil.clList.length;
      const nama = semua ? 'Lampung' : this.pilihCl.map(c => c.toLowerCase().replace(/(^|\s)\S/g, x => x.toUpperCase()).replace(/\s+/g, '')).join('_');
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `ODP_${nama}_${tgl}.kmz`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    },
    // Pasang ke dashboard: kirim ke /api/odp-publish → commit ke GitHub → Vercel pasang ulang
    pasang: '',
    async pasangKeDashboard() {
      const h = _kodpHasil; if (!h) return;
      const AKTIF = ['LAMPUNG BARAT', 'TANGGAMUS', 'PESISIR BARAT', 'LAMPUNG UTARA', 'WAY KANAN'];
      const N = x => String(x || '').toUpperCase().replace(/\s+/g, '');
      const baru = new Set(h.out.filter(o => AKTIF.includes(o.kab.toUpperCase())).map(o => N(o.odp)));
      let lama = new Set();
      try { const od = await getOdpJson(); lama = new Set((od.data || od).map(o => N(o.odp))); } catch (e) {}
      const tambah = [...baru].filter(x => !lama.has(x)).length, hilang = [...lama].filter(x => !baru.has(x)).length;
      if (!confirm(`Pasang data ODP baru ke dashboard?\n\nCluster aktif (Lampung Barat + Way Kanan):\n• Sekarang: ${lama.size.toLocaleString('id')} ODP\n• Sesudah: ${baru.size.toLocaleString('id')} ODP\n• Bertambah: ${tambah.toLocaleString('id')} ODP, hilang: ${hilang.toLocaleString('id')} ODP\n\nMaster se-Lampung: ${h.out.length.toLocaleString('id')} ODP.\nData akan aktif sekitar 1 menit setelah ini.`)) return;
      this.pasang = '⏳ Mengirim data…';
      try {
        const gz = await new Response(new Blob([JSON.stringify({ data: h.out })]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
        const r = await fetch('/api/odp-publish', { method: 'POST',
          headers: { Authorization: 'Bearer ' + (localStorage.getItem('wok_token') || ''), 'Content-Type': 'application/octet-stream' }, body: gz });
        const j = await r.json().catch(() => ({ ok: false, error: 'HTTP ' + r.status }));
        this.pasang = j.ok ? `✅ Terpasang (commit ${j.commit}): ${j.aktif.toLocaleString('id')} ODP cluster aktif, ${j.total.toLocaleString('id')} se-Lampung. Dashboard memakai data baru sekitar 1 menit lagi — setelah itu refresh halaman.`
                           : '❌ ' + j.error;
      } catch (e) { this.pasang = '❌ ' + e.message; }
    },
    // ── Untuk spreadsheet Monitoring DJP: hanya ODP yang TITIKNYA di cluster Lampung Barat + Way Kanan ──
    _wokKu() { const h = _kodpHasil; return h ? h.loc.filter(o => KODP_WOK_KU.includes(kodpCluster(o.kab))) : []; },
    // Sheet Val_Wilayah ODP: Label, Provinsi, Kabupaten/Kota, Kecamatan, Desa/Kelurahan
    async unduhValWil() {
      const XLSX = await this._lib('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js', 'XLSX');
      const seen = new Set(), aoa = [['Label', 'Provinsi', 'Kabupaten/Kota', 'Kecamatan', 'Desa/Kelurahan']];
      this._wokKu().forEach(o => { if (seen.has(o.odp)) return; seen.add(o.odp); aoa.push([o.odp, 'Lampung', o.kab, o.kec, o.desa]); });
      const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Val_Wilayah ODP');
      XLSX.writeFile(wb, 'Val_Wilayah_ODP_LampungBarat_WayKanan_' + kodpTgl() + '.xlsx', { compression: true });
    },
    // Sheet Update ODP (kolom A–AP): baris asli file ODP apa adanya, hanya ODP cluster Lampung Barat + Way Kanan
    async unduhUpdateOdp() {
      const pilih = new Set(this._wokKu().map(o => o.i)); if (!pilih.size || !_kodpFile) return;
      if (_kodpCsv) {
        const C = _kodpCsv, lines = [C.headRaw]; C.recs.forEach((raw, i) => { if (pilih.has(i)) lines.push(raw); });
        const blob = new Blob([lines.join(C.eol) + C.eol], { type: 'text/csv;charset=utf-8' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'Update_ODP_LampungBarat_WayKanan_' + kodpTgl() + '.csv'; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
        return;
      }
      const XLSX = await this._lib('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js', 'XLSX');
      const wb0 = XLSX.read(await _kodpFile.arrayBuffer(), { type: 'array' });
      const aoa = XLSX.utils.sheet_to_json(wb0.Sheets[wb0.SheetNames[0]], { header: 1, raw: false, defval: '' });
      const isi = aoa.slice(1).filter(r => r.some(v => String(v).trim() !== ''));
      const out = [aoa[0]].concat(isi.filter((r, i) => pilih.has(i)));
      const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(out), 'Update ODP');
      XLSX.writeFile(wb, 'Update_ODP_LampungBarat_WayKanan_' + kodpTgl() + '.xlsx', { compression: true });
    },
    unduhCek() {
      const h = _kodpHasil; if (!h || !window.XLSX) return;
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(h.cek.length ? h.cek : [{ Catatan: 'Tidak ada ODP yang perlu dicek' }]), 'Perlu dicek');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(h.kabList.map(([k, n]) => ({ Kabupaten: k, 'Jumlah ODP': n }))), 'Jumlah per kabupaten');
      XLSX.writeFile(wb, 'ODP_perlu_dicek.xlsx');
    },
  };
}
