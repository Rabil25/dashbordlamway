// ══════════════════════════════════════════════════════════════
//  Validasi Kendala Teknik
//  File House Keeping (kendala teknik) dari MyTIF → titik survei → ODP port tersedia (data ODP dashboard)
//  → jarak lewat jalan (OSRM via /api/osrm) → rekomendasi. Hasil disimpan di sheet Validasi_Kendala
//  (lewat Apps Script), lengkap dengan status tindak lanjut yang tidak hilang saat unggah ulang.
// ══════════════════════════════════════════════════════════════

const VK_BATAS = 250;          // meter lewat jalan
const VK_RADIUS = 500;         // kandidat ODP: garis lurus
const VK_MAKS_ODP = 10;        // kandidat per order
const VK_JALAN_RUMAH = 100;    // rumah lebih jauh dari ini ke jalan di peta → dicek manual
const VK_JENIS_JARAK = ['ODP FULL', 'ODP JAUH', 'RUTE/JALUR TARIKAN'];
const VK_REK = {
  PERLU: 'Perlu dicek ulang teknisi: ada ODP tersedia dalam 250 meter lewat jalan',
  MANUAL: 'Perlu dicek manual: jalan di sekitar rumah belum lengkap di peta',
  WAJAR: 'Kendala wajar: tidak ada ODP tersedia dalam 250 meter lewat jalan',
  BUKAN: 'Kendala bukan soal jarak ODP (tiang, jalan, dan lainnya)',
  TANPA: 'Titik survei kosong',
  PS: 'Sudah PS: pelanggan sudah terpasang',
};
const VK_STATUS = ['Sudah diminta cek ke teknisi', 'Valid kendala', 'Tidak valid, bisa dipasang'];

function vkMeter(a, b, c, d) {
  const R = 6371000, r = Math.PI / 180, dp = (c - a) * r, dl = (d - b) * r;
  return 2 * R * Math.asin(Math.sqrt(Math.sin(dp / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(dl / 2) ** 2));
}
function vkTitik(s) {
  const m = String(s || '').replace(/^'/, '').match(/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/);
  return m ? [+m[1], +m[2]] : null;
}

function vkSudahPs(sol, bima) { return /^PS$/i.test(String(sol).trim()) || /COMPWORK/i.test(bima); }
// Status MyTIF singkat: JALAN (masih ditangani), BATAL, PS
function vkMy(o) {
  if (vkSudahPs(o.SOLUSI, o.STATUS_BIMA)) return 'PS';
  if (/BATAL/i.test(o.SOLUSI) || (/CLOSED/i.test(o.STATUS_SOLUSI) && /CANCL/i.test(o.STATUS_BIMA))) return 'BATAL';
  if (o.STATUS_SOLUSI) return 'JALAN';
  return '';
}

function vkendalaData() {
  return {
    rows: [], busy: false, status: '', prog: 0, progMax: 0, muat: false,
    fRek: 'PERLU', fMy: '', fSto: '', fTl: 'BELUM', fBln: '', cari: '', buka: '', catatan: {}, disalin: '',

    _tok() { return localStorage.getItem('wok_token') || ''; },
    _gas() { const c = (typeof Alpine !== 'undefined' && Alpine.store) ? Alpine.store('cfg') : null; return (c && c.gasUrl) || DEFAULT_GAS_URL; },
    async _lib(url, name) {
      if (window[name]) return window[name];
      await new Promise((ok, no) => { const s = document.createElement('script'); s.src = url; s.onload = ok; s.onerror = () => no(new Error('Gagal memuat ' + url)); document.head.appendChild(s); });
      return window[name];
    },
    async _post(body) {
      const r = await fetch(this._gas(), { method: 'POST', body: JSON.stringify({ ...body, session_token: this._tok() }) });
      const d = await r.json(); if (!d.ok) throw new Error(d.error || 'Server menolak'); return d;
    },

    async init() { window.addEventListener('page-vkendala', () => { if (!this.rows.length) this.muatData(); }); },

    async muatData() {
      this.muat = true;
      try {
        const d = await this._post({ type: 'djp_vk_get' });
        this.rows = d.rows.map(r => { const o = {}; d.head.forEach((h, i) => o[h] = r[i]); try { o._odp = JSON.parse(o.DAFTAR_ODP || '[]'); } catch (e) { o._odp = []; } return o; });
      } catch (e) { this.status = '❌ ' + e.message; }
      this.muat = false;
    },

    // ── Unggah file MyTIF ──
    async unggah(e) {
      const files = [...(e.target.files || [])]; e.target.value = '';
      if (!files.length || this.busy) return;
      this.busy = true; this.status = 'Membaca file…';
      try {
        const order = new Map();
        for (const f of files) {
          const txt = await f.text(), head = txt.replace(/^\uFEFF/, '').split(/\r?\n/)[0] || '';
          const sep = ['\t', '|', ';', ','].reduce((b, c) => head.split(c).length > head.split(b).length ? c : b, ',');
          const { recs } = vordCsvSplit(txt, sep);
          const hd = recs[0].f.map(h => h.trim().toUpperCase());
          const ix = n => hd.indexOf(n);
          if (ix('ORDER ID') < 0 || ix('TIKOR SURVEI') < 0 || ix('SUB-KENDALA') < 0 || ix('SOLUSI') < 0)
            throw new Error(`File ${f.name} bukan file House Keeping MyTIF (kolom ORDER ID, TIKOR SURVEI, SUB-KENDALA, SOLUSI harus ada)`);
          recs.slice(1).forEach(r => {
            const g = n => ix(n) < 0 ? '' : (r.f[ix(n)] || '').trim();
            const id = g('ORDER ID'); if (!id) return;
            if (!/KENDALA TEKNIK/i.test(g('KENDALA'))) return;
            const hv = g('HASIL VALIDASI'), m = hv.match(/ODP-[A-Z]{3}-[A-Z]{2,3}\/\d+/i);
            order.set(id, { id, nama: g('PELANGGAN'), sto: g('STO'), sub: g('SUB-KENDALA'), odp: m ? m[0].toUpperCase() : '',
              tikor: g('TIKOR SURVEI').replace(/^'/, ''), worklog: hv, tgl: g('DATECREATED'),
              stSol: g('STATUS SOLUSI'), sol: g('SOLUSI'), step: g('STEP'), bima: g('STATUS BIMA'),
              tsel: g('UPDATE TIM TSEL'), proyek: [g('NAMA PROYEK'), g('STATUS PROYEK')].filter(Boolean).join(' · '), tglUpd: g('TANGGAL UPDATE') });
          });
        }
        const list = [...order.values()];
        if (!list.length) throw new Error('Tidak ada order kendala teknik di file');
        if (!this.rows.length) await this.muatData();
        await this._proses(list, false);
      } catch (err) { this.status = '❌ ' + err.message; }
      this.busy = false;
    },

    // Hitung jarak hanya untuk order baru / titik survei atau jenis kendala berubah (paksa = semua)
    async _proses(list, paksa) {
      const lama = new Map(this.rows.map(r => [r.ORDER_ID, r]));
      const SALIN = ['REKOMENDASI', 'JML_ODP_250', 'ODP_TERDEKAT', 'JARAK_JALAN_M', 'PORT', 'DAFTAR_ODP'];
      const pakaiLama = [], hitung = [];
      list.forEach(o => {
        const r = lama.get(o.id);
        const sama = r && r.DICEK_AT && r.TIKOR_SURVEI === o.tikor && String(r.SUB_STATUS).toUpperCase() === String(o.sub).toUpperCase()
          && (r.REKOMENDASI === VK_REK.PS) === vkSudahPs(o.sol, o.bima);
        (sama && !paksa ? pakaiLama : hitung).push([o, r]);
      });
      let odp = [];
      if (hitung.length) { this.status = 'Memuat data ODP…'; const od = await getOdpJson(); odp = (od.data || od).filter(o => (+o.avai || 0) >= 1); }
      this.progMax = hitung.length; this.prog = 0;
      const hasil = pakaiLama.map(([o, r]) => { const b = this._baris(o); SALIN.forEach(k => b[k] = r[k]); return b; });
      for (const [o] of hitung) {
        this.prog++; this.status = `Menghitung jarak lewat jalan ${this.prog} dari ${hitung.length} order (${pakaiLama.length} order lama tidak perlu dihitung ulang)…`;
        hasil.push(await this._cek(o, odp));
      }
      this.status = 'Menyimpan hasil…';
      for (let i = 0; i < hasil.length; i += 300) await this._post({ type: 'djp_vk_save', rows: hasil.slice(i, i + 300) });
      await this.muatData();
      const n = hasil.filter(h => h.REKOMENDASI === VK_REK.PERLU).length;
      this.status = `✅ ${hasil.length} order disimpan: ${hitung.length} dihitung jaraknya, ${pakaiLama.length} memakai hasil sebelumnya. ${n} order perlu dicek ulang teknisi.`;
      this.fRek = 'PERLU'; this.fTl = 'BELUM';
    },

    // Tombol: hitung ulang jarak semua order tersimpan (mis. setelah data ODP diperbarui)
    async cekUlangSemua() {
      if (this.busy || !this.rows.length) return;
      if (!confirm(`Hitung ulang jarak lewat jalan untuk ${this.rows.length} order? Sekitar ${Math.ceil(this.rows.length * 1.1 / 60)} menit. Status tindak lanjut tidak berubah.`)) return;
      this.busy = true;
      try {
        const list = this.rows.map(r => ({ id: r.ORDER_ID, nama: r.PELANGGAN, sto: r.STO, sub: r.SUB_STATUS, odp: r.ODP_ORDER, tikor: r.TIKOR_SURVEI,
          worklog: r.WORKLOG, tgl: r.TGL_ORDER, stSol: r.STATUS_SOLUSI, sol: r.SOLUSI, step: r.STEP, bima: r.STATUS_BIMA, tsel: r.UPDATE_TSEL,
          proyek: r.PROYEK, tglUpd: r.TGL_UPDATE_HK }));
        await this._proses(list, true);
      } catch (err) { this.status = '❌ ' + err.message; }
      this.busy = false;
    },

    _baris(o) {
      const BLN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
      const bln = (() => { const m = String(o.tgl).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); return m ? BLN[+m[2] - 1] + ' ' + m[3] : ''; })();
      return { ORDER_ID: o.id, PELANGGAN: o.nama, STO: o.sto, SUB_STATUS: o.sub, ODP_ORDER: o.odp, TIKOR_SURVEI: o.tikor,
        WORKLOG: o.worklog, TGL_ORDER: o.tgl, BULAN_ORDER: bln,
        STATUS_SOLUSI: o.stSol, SOLUSI: o.sol, STEP: o.step, STATUS_BIMA: o.bima, UPDATE_TSEL: o.tsel, PROYEK: o.proyek, TGL_UPDATE_HK: o.tglUpd,
        JML_ODP_250: '0', ODP_TERDEKAT: '', JARAK_JALAN_M: '', PORT: '', DAFTAR_ODP: '[]' };
    },

    async _cek(o, odp) {
      const r = this._baris(o);
      const t = vkTitik(o.tikor);
      if (!t) { r.REKOMENDASI = vkSudahPs(o.sol, o.bima) ? VK_REK.PS : VK_REK.TANPA; return r; }
      if (vkSudahPs(o.sol, o.bima) && !VK_JENIS_JARAK.includes(String(o.sub).toUpperCase())) { r.REKOMENDASI = VK_REK.PS; return r; }
      if (!VK_JENIS_JARAK.includes(String(o.sub).toUpperCase())) { r.REKOMENDASI = VK_REK.BUKAN; return r; }
      const kand = odp.map(x => ({ x, gl: vkMeter(t[0], t[1], x.lat, x.lng) })).filter(k => k.gl <= VK_RADIUS)
        .sort((a, b) => a.gl - b.gl).slice(0, VK_MAKS_ODP);
      let jalanRumah = 0, hit = [];
      if (kand.length) {
        const pts = [[t[1], t[0]], ...kand.map(k => [k.x.lng, k.x.lat])].map(p => p.join(',')).join(';');
        const t0 = Date.now();
        try {
          const j = await fetch('/api/osrm?pts=' + encodeURIComponent(pts), { headers: { Authorization: 'Bearer ' + this._tok() } }).then(x => x.json());
          if (j.ok) { jalanRumah = j.keJalanRumah; hit = kand.map((k, i) => ({ odp: k.x.odp, lat: k.x.lat, lng: k.x.lng, port: +k.x.avai, gl: Math.round(k.gl), jalan: j.jarak[i] })); }
        } catch (e) {}
        const tunggu = 1100 - (Date.now() - t0); if (tunggu > 0) await new Promise(s => setTimeout(s, tunggu));   // batas server OSRM umum ±1 per detik
      }
      const ok = hit.filter(h => h.jalan != null).sort((a, b) => a.jalan - b.jalan);
      const dalam = ok.filter(h => h.jalan <= VK_BATAS);
      const glMin = kand.length ? kand[0].gl : Infinity;
      if (dalam.length && jalanRumah <= VK_JALAN_RUMAH) r.REKOMENDASI = VK_REK.PERLU;
      else if (jalanRumah > VK_JALAN_RUMAH || (!hit.length && kand.length) || glMin <= 150) r.REKOMENDASI = VK_REK.MANUAL;
      else r.REKOMENDASI = VK_REK.WAJAR;
      if (ok[0]) { r.ODP_TERDEKAT = ok[0].odp; r.JARAK_JALAN_M = String(ok[0].jalan); r.PORT = String(ok[0].port); }
      r.JML_ODP_250 = String(dalam.length);
      r.DAFTAR_ODP = JSON.stringify(dalam.map(h => [h.odp, h.jalan, h.port, h.lat, h.lng]));
      if (vkSudahPs(o.sol, o.bima)) r.REKOMENDASI = VK_REK.PS;
      return r;
    },

    async salin(teks, label) {
      try { await navigator.clipboard.writeText(teks); }
      catch (e) { const t = document.createElement('textarea'); t.value = teks; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); }
      this.disalin = '✅ ' + label + ' disalin: ' + teks; clearTimeout(this._tSalin); this._tSalin = setTimeout(() => this.disalin = '', 2500);
    },

    // ── Status tindak lanjut ──
    async setTl(o, st) {
      const cat = this.catatan[o.ORDER_ID] != null ? this.catatan[o.ORDER_ID] : (o.TL_CATATAN || '');
      try {
        const d = await this._post({ type: 'djp_vk_status', order_id: o.ORDER_ID, status: st, catatan: cat });
        [o.TL_STATUS, o.TL_CATATAN, o.TL_OLEH, o.TL_AT] = d.tl;
      } catch (e) { alert('Gagal menyimpan status: ' + e.message); }
    },

    // ── Tampilan ──
    warnaTl(o) { return { 'Sudah diminta cek ke teknisi': '#ea580c', 'Valid kendala': '#15803d', 'Tidak valid, bisa dipasang': '#b91c1c' }[o.TL_STATUS] || '#9ca3af'; },
    labelTl(o) { return { 'Sudah diminta cek ke teknisi': 'Diminta cek', 'Valid kendala': 'Valid kendala', 'Tidak valid, bisa dipasang': 'Tidak valid' }[o.TL_STATUS] || 'Belum'; },
    my(o) { return vkMy(o); },
    labelMy(o) { const k = vkMy(o); if (k === 'PS') return 'Sudah PS'; if (k === 'BATAL') return 'Batal';
      if (k === 'JALAN') return 'Masih ditangani' + (o.SOLUSI ? ': ' + o.SOLUSI + (o.STEP ? ' (' + o.STEP + ')' : '') : ' (belum ada solusi)'); return '–'; },
    warnaMy(o) { return { PS: '#15803d', BATAL: '#6b7280', JALAN: '#2563eb' }[vkMy(o)] || '#9ca3af'; },
    kunci(o) { return Object.keys(VK_REK).find(k => VK_REK[k] === o.REKOMENDASI) || 'BUKAN'; },
    get stoList() { return [...new Set(this.rows.map(o => o.STO).filter(Boolean))].sort(); },
    get blnList() { return [...new Set(this.rows.map(o => o.BULAN_ORDER).filter(Boolean))]; },
    get ringkas() {
      const n = { total: this.rows.length }; Object.keys(VK_REK).forEach(k => n[k] = 0);
      this.rows.forEach(o => n[this.kunci(o)]++);
      const perlu = this.rows.filter(o => this.kunci(o) === 'PERLU');
      n.belum = perlu.filter(o => !o.TL_STATUS).length;
      n.diminta = perlu.filter(o => o.TL_STATUS === VK_STATUS[0]).length;
      n.valid = perlu.filter(o => o.TL_STATUS === VK_STATUS[1]).length;
      n.tidak = perlu.filter(o => o.TL_STATUS === VK_STATUS[2]).length;
      const sto = {}; perlu.forEach(o => { const s = sto[o.STO] = sto[o.STO] || { n: 0, belum: 0, diminta: 0, selesai: 0 }; s.n++;
        if (!o.TL_STATUS) s.belum++; else if (o.TL_STATUS === VK_STATUS[0]) s.diminta++; else s.selesai++; });
      n.sto = Object.entries(sto).sort((a, b) => b[1].belum - a[1].belum || b[1].n - a[1].n);
      return n;
    },
    get tampil() {
      const q = this.cari.trim().toUpperCase();
      return this.rows.filter(o => (!this.fRek || this.kunci(o) === this.fRek) && (!this.fMy || vkMy(o) === this.fMy) && (!this.fSto || o.STO === this.fSto) && (!this.fBln || o.BULAN_ORDER === this.fBln)
        && (!this.fTl || (this.fTl === 'BELUM' ? !o.TL_STATUS : o.TL_STATUS === this.fTl))
        && (!q || (o.ORDER_ID + ' ' + o.PELANGGAN + ' ' + o.ODP_ORDER).toUpperCase().includes(q)))
        .sort((a, b) => (+a.JARAK_JALAN_M || 9e9) - (+b.JARAK_JALAN_M || 9e9));
    },
    peta(o, h) { const t = vkTitik(o.TIKOR_SURVEI); return t ? `https://www.google.com/maps/dir/?api=1&origin=${t[0]},${t[1]}&destination=${h[3]},${h[4]}&travelmode=walking` : '#'; },

    async unduh() {
      const XLSX = await this._lib('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js', 'XLSX');
      const maks = Math.max(1, ...this.rows.map(o => o._odp.length));
      const H = ['ID Order', 'Pelanggan', 'STO', 'Bulan order', 'Jenis kendala', 'ODP disebut di hasil validasi', 'Titik survei MyTIF', 'Rekomendasi',
        'Jumlah ODP tersedia dalam 250 meter lewat jalan', 'ODP tersedia terdekat', 'Jarak lewat jalan (meter)', 'Port tersedia',
        ...Array.from({ length: maks }, (_, i) => `ODP tersedia ke-${i + 1} (jarak lewat jalan, port)`),
        'Status di MyTIF', 'Solusi', 'Tahap solusi', 'Status BIMA', 'Update Tim TSEL', 'Proyek iHLD', 'Tanggal update House Keeping',
        'Status tindak lanjut', 'Catatan tindak lanjut', 'Diubah oleh', 'Waktu diubah', 'Hasil validasi MyTIF', 'Tanggal order', 'Pertama ditandai', 'Terakhir dicek'];
      const baris = o => [o.ORDER_ID, o.PELANGGAN, o.STO, o.BULAN_ORDER, o.SUB_STATUS, o.ODP_ORDER, o.TIKOR_SURVEI, o.REKOMENDASI,
        +o.JML_ODP_250 || 0, o.ODP_TERDEKAT, o.JARAK_JALAN_M === '' ? '' : +o.JARAK_JALAN_M, o.PORT === '' ? '' : +o.PORT,
        ...Array.from({ length: maks }, (_, i) => o._odp[i] ? `${o._odp[i][0]} (${o._odp[i][1]} meter, ${o._odp[i][2]} port)` : ''),
        this.labelMy(o), o.SOLUSI, o.STEP, o.STATUS_BIMA, o.UPDATE_TSEL, o.PROYEK, o.TGL_UPDATE_HK,
        o.TL_STATUS || 'Belum ditindaklanjuti', o.TL_CATATAN, o.TL_OLEH, o.TL_AT, o.WORKLOG, o.TGL_ORDER, o.PERTAMA_DITANDAI, o.DICEK_AT];
      const urut = [...this.rows].sort((a, b) => (+a.JARAK_JALAN_M || 9e9) - (+b.JARAK_JALAN_M || 9e9));
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([H, ...urut.filter(o => this.kunci(o) === 'PERLU').map(baris)]), 'Perlu dicek ulang teknisi');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([H, ...urut.map(baris)]), 'Semua order');
      const n = this.ringkas;
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Rekomendasi', 'Jumlah order'], ...Object.keys(VK_REK).map(k => [VK_REK[k], n[k]]), [],
        ['Tindak lanjut order yang perlu dicek ulang', 'Jumlah order'], ['Belum ditindaklanjuti', n.belum], ...VK_STATUS.map((s, i) => [s, [n.diminta, n.valid, n.tidak][i]]), [],
        ['Catatan: jarak lewat jalan dihitung dengan OSRM (peta OpenStreetMap) ditambah jarak rumah dan ODP ke jalan terdekat. ODP tersedia = port tersedia minimal 1, dari data ODP terakhir yang dipasang di dashboard.']]), 'Ringkasan');
      const t = new Date(); XLSX.writeFile(wb, `Validasi_Kendala_Teknik_${String(t.getDate()).padStart(2, '0')}-${String(t.getMonth() + 1).padStart(2, '0')}-${t.getFullYear()}.xlsx`, { compression: true });
    },
  };
}
