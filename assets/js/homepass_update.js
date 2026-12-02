// ================================================================
//  Perbarui data homepass (file IT "Green Only") → data/homepass/<cluster>.json
//  Kolom wajib: homepass, latitude, longitude, odp_name
//  Nama ODP disesuaikan ke data ODP dashboard: daftar padanan data/homepass/alias_odp.json,
//  lalu beda format nomor (nol di depan, garis miring) bila jarak ≤ 100 m.
// ================================================================
let _hpuFile = null, _hpuHasil = null;

function homepassUpdateData() {
  const N = x => String(x || '').toUpperCase().replace(/\s+/g, '');
  const F = x => N(x).replace(/\//g, '').replace(/\d+/g, m => String(parseInt(m, 10)));
  const jarak = (a, b, c, d) => 6371000 * Math.hypot((c - a) * Math.PI / 180, (d - b) * Math.PI / 180 * Math.cos(a * Math.PI / 180));
  const slugOf = kab => (clusterOfKab(kab) || '').toLowerCase().replace(/\s+/g, '-');
  return {
    adaFile: false, busy: false, status: '', hasil: null, pasang: '',
    pilih(e) { _hpuFile = e.target.files[0] || null; this.adaFile = !!_hpuFile; this.hasil = null; _hpuHasil = null; this.status = ''; this.pasang = ''; },
    async proses() {
      if (!_hpuFile) return;
      this.busy = true; this.hasil = null; this.pasang = '';
      try {
        if (!window.XLSX) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js'; s.onload = ok; s.onerror = () => no(new Error('Gagal memuat pembaca Excel')); document.head.appendChild(s); });
        this.status = 'Membaca file (file Excel besar bisa sampai 1 menit, CSV lebih cepat)…';
        await new Promise(r => setTimeout(r, 30));
        const t0 = performance.now();
        const isCsv = /\.csv$/i.test(_hpuFile.name);
        const wb = isCsv ? XLSX.read(await _hpuFile.text(), { type: 'string', raw: true }) : XLSX.read(await _hpuFile.arrayBuffer(), { type: 'array', dense: true });
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '', raw: true });
        const head = (rows[0] || []).map(h => String(h).trim().toLowerCase());
        const ci = n => head.indexOf(n), iH = ci('homepass'), iLat = ci('latitude'), iLng = ci('longitude'), iOdp = ci('odp_name'), iFlag = ci('customer_flag'), iRes = ci('reservation_status');
        if ([iH, iLat, iLng, iOdp].some(i => i < 0)) throw new Error('Kolom wajib tidak lengkap. Harus ada: homepass, latitude, longitude, odp_name');
        this.status = 'Mencocokkan ' + (rows.length - 1).toLocaleString('id') + ' homepass ke data ODP…';
        await new Promise(r => setTimeout(r, 30));
        const od = await getOdpJson(), odps = od.data || od, ours = new Map(), byF = new Map();
        odps.forEach(o => { const k = N(o.odp); if (!ours.has(k)) ours.set(k, o); });
        ours.forEach((o, k) => { const f = F(k); byF.set(f, (byF.get(f) || []).concat([o])); });
        let alias = {}; try { alias = (await fetch('data/homepass/alias_odp.json', { cache: 'no-cache' }).then(r => r.json())).alias || {}; } catch (e) {}
        const grp = new Map(); let na = 0, kosong = 0, bukanGreen = 0;
        for (let i = 1; i < rows.length; i++) {
          const r = rows[i]; const id = String(r[iH] ?? '').trim(); if (!id) continue;
          if ((iFlag >= 0 && String(r[iFlag]).toLowerCase() !== 'green') || (iRes >= 0 && String(r[iRes]).toLowerCase() !== 'available')) { bukanGreen++; continue; }
          const k = N(r[iOdp]); if (!k) { kosong++; continue; } if (k === 'N/A') { na++; continue; }
          const lat = +r[iLat], lng = +r[iLng]; if (!isFinite(lat) || !isFinite(lng) || !lat) continue;
          let g = grp.get(k); if (!g) grp.set(k, g = { nama: String(r[iOdp]).trim(), list: [], sLat: 0, sLng: 0 });
          g.list.push([id, Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6]); g.sLat += lat; g.sLng += lng;
        }
        const files = {}, tdk = [], padan = []; let terpakai = 0;
        grp.forEach((g, k) => {
          const lat = g.sLat / g.list.length, lng = g.sLng / g.list.length;
          let t = ours.get(k) || (alias[g.nama] && ours.get(N(alias[g.nama]))) || null;
          if (!t) { const c = byF.get(F(k)) || []; if (c.length === 1 && jarak(lat, lng, +c[0].lat, +c[0].lng) <= 100) t = c[0]; }
          const sl = t && slugOf(t.kab);
          if (!t || !sl) { tdk.push({ 'Nama ODP di File Homepass': g.nama, 'Jumlah Homepass': g.list.length, 'Latitude (rata-rata homepass)': +lat.toFixed(6), 'Longitude (rata-rata homepass)': +lng.toFixed(6), 'Keterangan': t ? 'ODP di luar cluster aktif' : 'Nama ODP tidak ada di data ODP' }); return; }
          if (N(t.odp) !== k) padan.push(g.nama + ' → ' + t.odp);
          const f = files[sl] = files[sl] || {}; f[t.odp] = (f[t.odp] || []).concat(g.list); terpakai += g.list.length;
        });
        // pembanding dengan data yang terpasang sekarang
        const banding = {};
        for (const sl of Object.keys(files)) {
          let lama = null; try { lama = await fetch('data/homepass/' + sl + '.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : null); } catch (e) {}
          const lo = new Set(Object.keys((lama && lama.data) || {}).map(N)), bo = new Set(Object.keys(files[sl]).map(N));
          banding[sl] = { lamaHp: lama ? lama.homepass : 0, lamaOdp: lo.size, baruHp: Object.values(files[sl]).reduce((s, v) => s + v.length, 0), baruOdp: bo.size,
            odpBaru: [...bo].filter(x => !lo.has(x)).length, odpHilang: [...lo].filter(x => !bo.has(x)).length };
        }
        _hpuHasil = { files, tdk };
        this.hasil = { detik: ((performance.now() - t0) / 1000).toFixed(1), baris: rows.length - 1, terpakai, na, kosong, bukanGreen,
          tdkOdp: tdk.length, tdkHp: tdk.reduce((s, x) => s + x['Jumlah Homepass'], 0), padan, banding: Object.entries(banding) };
        this.status = '';
      } catch (e) { this.status = '❌ ' + e.message; }
      this.busy = false;
    },
    namaCl(sl) { return sl.replace(/-/g, ' ').replace(/(^|\s)\S/g, x => x.toUpperCase()); },
    unduhTdk() {
      const h = _hpuHasil; if (!h || !window.XLSX) return;
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(h.tdk.length ? h.tdk.sort((a, b) => b['Jumlah Homepass'] - a['Jumlah Homepass']) : [{ Catatan: 'Semua ODP di file dikenali' }]), 'ODP Tidak Dikenal');
      XLSX.writeFile(wb, 'ODP_Homepass_Tidak_Dikenal.xlsx');
    },
    async pasangKeDashboard() {
      const h = _hpuHasil; if (!h) return;
      const ring = this.hasil.banding.map(([sl, b]) => `• ${this.namaCl(sl)}: ${b.lamaHp.toLocaleString('id')} → ${b.baruHp.toLocaleString('id')} homepass (${b.baruOdp.toLocaleString('id')} ODP)`).join('\n');
      if (!confirm(`Pasang data homepass baru ke dashboard?\n\n${ring}\n\nData homepass lama untuk cluster ini akan diganti. Data akan aktif sekitar 1 menit setelah ini.`)) return;
      this.pasang = '⏳ Mengirim data…';
      try {
        const upd = new Date().toISOString().slice(0, 10), out = {};
        for (const [sl, data] of Object.entries(h.files))
          out[sl] = { updated: upd, sumber: 'File homepass dari IT, diperbarui lewat halaman Konversi ODP', odp: Object.keys(data).length, homepass: Object.values(data).reduce((s, v) => s + v.length, 0), data };
        const gz = await new Response(new Blob([JSON.stringify({ files: out })]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
        const r = await fetch('/api/homepass-publish', { method: 'POST', headers: { Authorization: 'Bearer ' + (localStorage.getItem('wok_token') || ''), 'Content-Type': 'application/octet-stream' }, body: gz });
        const j = await r.json().catch(() => ({ ok: false, error: 'HTTP ' + r.status }));
        this.pasang = j.ok ? `✅ Terpasang (commit ${j.commit}): ${j.homepass.toLocaleString('id')} homepass. Dashboard memakai data baru sekitar 1 menit lagi.` : '❌ ' + j.error;
      } catch (e) { this.pasang = '❌ ' + e.message; }
    },
  };
}
