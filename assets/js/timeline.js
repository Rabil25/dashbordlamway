// ================================================================
//  Timeline Desa — arah plan DJP per desa sepanjang bulan berjalan.
//  Sumber plan  : /api/data?type=djp_plan (sheet DJP_Plan, read-only)
//  Kategori desa: klasifikasiDesa() milik menu Prioritas, dihitung per
//                 CLUSTER tanpa filter kabupaten agar warna desa konsisten.
//  Komponen nested Alpine: properti induk (cluster, prioritasOdpRaw,
//  klasifikasiDesa, loadPrioritas, sessionToken) diakses lewat scope Alpine.
// ================================================================

const TL_KAT = {
  prioritas: { label: 'Prioritas', color: '#ef4444', order: 1 },
  strategis: { label: 'Strategis', color: '#f97316', order: 2 },
  cadangan:  { label: 'Cadangan',  color: '#eab308', order: 3 },
  skip:      { label: 'Skip',      color: '#9ca3af', order: 4 },
  lain:      { label: 'Tanpa data', color: '#cbd5e1', order: 5 },
};
const TL_HARI = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

function tlKey(kec, desa) {
  return (kec || '').trim().toUpperCase() + '||' + (desa || '').trim().toUpperCase();
}

// Cache hasil hitung berat (di luar proxy Alpine): dihitung ulang hanya bila dependensi berubah
const _tlCache = {};
function _tlMemo(name, deps, fn) {
  const c = _tlCache[name];
  if (c && c.deps.length === deps.length && c.deps.every((d, i) => d === deps[i])) return c.val;
  const val = fn(); _tlCache[name] = { deps, val }; return val;
}

function timelineData() {
  return {
    tlPeriode: currentPeriod(),
    tlRows: [],
    tlLoading: false,
    tlError: '',
    tlLoaded: false,
    tlSel: '',          // 'yyyy-mm-dd' tanggal terpilih
    tlKab: '',
    tlSf: '',
    tlKat: '',          // filter kategori
    tlOpen: {},         // desa yang dibuka daftar ODP-nya
    tlReal: [],         // kunjungan nyata (DJP_Realisasi_Baru) bulan ini
    tlPvrSt: '',        // filter status Plan vs Realisasi
    tlSfSt: '',         // filter status tabel SF DJP per hari

    async tlLoad(force = false) {
      if (this.tlLoading) return;
      if (this.tlLoaded && !force) return;
      this.tlLoading = true;
      this.tlError = '';
      try {
        const tasks = [
          fetch(`/api/data?type=djp_plan&bulan=${encodeURIComponent(this.tlPeriode)}` + (force ? `&_=${Date.now()}` : ''),
                { headers: { Authorization: 'Bearer ' + this.sessionToken } })
            .then(async r => {
              const d = await r.json().catch(() => ({}));
              if (!r.ok || !d.ok) throw new Error(d.error || ('HTTP ' + r.status));
              return d.data || [];
            }),
        ];
        // Kategori desa butuh data ODP + PS (sama dengan menu Prioritas)
        tasks.push(fetch(`/api/data?type=djp_real&bulan=${encodeURIComponent(this.tlPeriode)}`, { headers: { Authorization: 'Bearer ' + this.sessionToken } })
          .then(r => r.json()).then(d => (d && d.data) || []).catch(() => []));
        if (!this.prioritasOdpRaw.length) tasks.push(this.loadPrioritas());
        const [rows, real] = await Promise.all(tasks);
        this.tlRows = rows; this.tlReal = real || [];
        this.tlLoaded = true;
        this.tlPickDefault();
      } catch (e) {
        this.tlError = e.message || String(e);
      } finally {
        this.tlLoading = false;
      }
    },

    // Pindah bulan (‹ / ›): muat ulang plan & realisasi bulan itu
    tlGeser(n) {
      if (this.tlLoading) return;
      const y = periodYear(this.tlPeriode), m = periodMonth(this.tlPeriode) - 1 + n;
      const d = new Date(y, m, 1);
      this.tlPeriode = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
      this.tlRows = []; this.tlReal = []; this.tlSel = ''; this.tlOpen = {}; this.tlLoaded = false;
      this.tlLoad(true);
    },

    // Tanggal awal: hari ini bila ada plan, jika tidak tanggal plan terakhir
    tlPickDefault() {
      const today = localYMD(new Date());
      const days = this.tlDays.filter(d => d.desas.length);
      if (days.some(d => d.tgl === today)) this.tlSel = today;
      else if (days.length) this.tlSel = days[days.length - 1].tgl;
      else this.tlSel = today;
      this.$nextTick(() => {
        const el = document.querySelector('.tl-day.is-sel');
        if (el) el.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
      });
    },

    // Peta kategori per desa (per cluster, tanpa filter kab/kategori)
    get tlKatMap() {
      return _tlMemo('tlKatMap', [this.cluster, this.prioritasOdpRaw, this.penetrasiData], () => {
      const m = {};
      if (!this.prioritasOdpRaw.length) return m;
      this.klasifikasiDesa('', '').forEach(d => {
        m[tlKey(d.kec, d.desa)] = { kat: d.kat, skor: d.skorPotensi, kab: d.kab, kec: d.kec, desa: d.desa, avail: d.totalAvail };
      });
      return m;
      });
    },

    get tlClusterRows() {
      return _tlMemo('tlClusterRows', [this.cluster, this.tlKab, this.tlSf, this.tlRows], () => {
      const kabs = (CLUSTER[this.cluster]?.kab || []).map(k => k.toUpperCase());
      return this.tlRows.filter(r =>
        kabs.includes((r.kab || '').toUpperCase()) &&
        (!this.tlKab || r.kab === this.tlKab.toUpperCase()) &&
        (!this.tlSf || r.username_sf === this.tlSf));
      });
    },

    get tlSfList() {
      const kabs = (CLUSTER[this.cluster]?.kab || []).map(k => k.toUpperCase());
      const m = {};
      this.tlRows.forEach(r => { if (kabs.includes(r.kab)) m[r.username_sf] = r.nama_sf || r.username_sf; });
      return Object.entries(m).map(([u, n]) => ({ u, n })).sort((a, b) => a.n.localeCompare(b.n));
    },

    // Satu entri per hari di bulan berjalan, berisi desa yang diplan
    get tlDays() {
      return _tlMemo('tlDays', [this.cluster, this.tlKab, this.tlSf, this.tlKat, this.tlPeriode, this.tlRows, this.tlReal, this.tlKatMap, localYMD(new Date())], () => {
      const p = this.tlPeriode, n = daysInPeriod(p), km = this.tlKatMap;
      const today = localYMD(new Date());
      const byTgl = {};
      this.tlClusterRows.forEach(r => {
        const k = tlKey(r.kec, r.desa);
        const day = byTgl[r.tgl] || (byTgl[r.tgl] = {});
        const d = day[k] || (day[k] = {
          key: k, desa: r.desa, kec: r.kec, kab: r.kab,
          kat: km[k]?.kat || 'lain', skor: km[k]?.skor ?? null, odps: [], sf: {},
        });
        d.odps.push({ odp: r.odp, sf: r.nama_sf || r.username_sf });
        d.sf[r.username_sf] = r.nama_sf || r.username_sf;
      });
      // SF per hari: plan vs realisasi (username dinormalisasi UPPER)
      const U = v => String(v || '').trim().toUpperCase();
      const kabs = (CLUSTER[this.cluster]?.kab || []).map(k => k.toUpperCase());
      const sfPlan = {}, sfReal = {}, sfNm = {}, dsReal = {};
      this.tlClusterRows.forEach(r => { (sfPlan[r.tgl] || (sfPlan[r.tgl] = new Set())).add(U(r.username_sf)); sfNm[U(r.username_sf)] = r.nama_sf || r.username_sf; });
      this.tlReal.forEach(r => { const kab = U(r.kab);
        if (!kabs.includes(kab) || (this.tlKab && kab !== U(this.tlKab)) || (this.tlSf && U(r.username_sf) !== U(this.tlSf))) return;
        (sfReal[r.tgl] || (sfReal[r.tgl] = new Set())).add(U(r.username_sf));
        if (r.desa) { const dm = dsReal[r.tgl] || (dsReal[r.tgl] = {}), k = tlKey(r.kec, r.desa);
          (dm[k] || (dm[k] = { key: k, desa: r.desa, kec: r.kec, kab: r.kab, sf: new Set() })).sf.add(sfNm[U(r.username_sf)] || r.nama_sf || r.username_sf); } });
      const out = [];
      for (let i = 1; i <= n; i++) {
        const tgl = p + '-' + String(i).padStart(2, '0');
        const dt = new Date(tgl + 'T00:00:00');
        let desas = Object.values(byTgl[tgl] || {})
          .map(d => ({ ...d, sfNames: Object.values(d.sf) }))
          .sort((a, b) => TL_KAT[a.kat].order - TL_KAT[b.kat].order || (b.skor ?? -1) - (a.skor ?? -1));
        const odpCount = desas.reduce((s, d) => s + d.odps.length, 0);
        const dr = dsReal[tgl] || {};
        desas = desas.map(d => ({ ...d, vis: !!dr[d.key] }));
        const planKeys = new Set(desas.map(d => d.key));
        const desaR = Object.keys(dr).length;
        const luarPlan = Object.values(dr).filter(d => !planKeys.has(d.key)).map(d => ({ ...d, sfNames: [...d.sf] }));
        if (this.tlKat) desas = desas.filter(d => d.kat === this.tlKat);
        out.push({
          tgl, day: i, hari: TL_HARI[dt.getDay()], minggu: dt.getDay() === 0,
          isToday: tgl === today, isFuture: tgl > today,
          desas, odpCount,
          sfCount: new Set(desas.flatMap(d => Object.keys(d.sf))).size,
          desaR, desaRPlan: desas.filter(d => d.vis).length, luarPlan,
          sfP: (sfPlan[tgl]?.size) || 0, sfR: (sfReal[tgl]?.size) || 0,
          sfMiss: [...(sfPlan[tgl] || [])].filter(u => !sfReal[tgl]?.has(u)).map(u => sfNm[u]).sort(),
        });
      }
      return out;
      });
    },

    // ── Plan vs Realisasi per desa (bulan ini, s.d. hari ini) ──
    // Di-plan = SF×hari desa masuk plan · Dikunjungi = SF×hari desa dikunjungi (realisasi)
    get tlPvrAll() {
      return _tlMemo('tlPvrAll', [this.cluster, this.tlKab, this.tlSf, this.tlKat, this.tlPeriode, this.tlRows, this.tlReal, this.tlKatMap, localYMD(new Date())], () => {
      const kabs = (CLUSTER[this.cluster]?.kab || []).map(k => k.toUpperCase()), today = localYMD(new Date()), km = this.tlKatMap;
      const okKab = kab => kabs.includes(kab) && (!this.tlKab || kab === this.tlKab.toUpperCase());
      const m = {};
      const get = (kab, kec, desa) => { const k = tlKey(kec, desa); return m[k] || (m[k] = { key: k, kab, kec, desa, kat: km[k]?.kat || 'lain', plan: new Set(), vis: new Set() }); };
      this.tlRows.forEach(r => { const kab = (r.kab || '').toUpperCase(); if (!okKab(kab) || !r.desa || r.tgl > today) return;
        if (this.tlSf && r.username_sf !== this.tlSf) return; get(kab, r.kec, r.desa).plan.add(r.username_sf + '|' + r.tgl); });
      this.tlReal.forEach(r => { const kab = (r.kab || '').toUpperCase(); if (!okKab(kab) || !r.desa) return;
        if (this.tlSf && r.username_sf !== String(this.tlSf).toUpperCase()) return; get(kab, r.kec, r.desa).vis.add(r.username_sf + '|' + r.tgl); });
      return Object.values(m).map(d => {
        const p = d.plan.size, v = d.vis.size;
        const st = !p ? 'luar' : !v ? 'tidak' : v / p >= 0.8 ? 'sesuai' : 'kurang';
        return { ...d, plan: p, vis: v, st };
      }).filter(d => (!this.tlKat || d.kat === this.tlKat))
        .sort((a, b) => ({ tidak: 0, kurang: 1, sesuai: 2, luar: 3 }[a.st] - { tidak: 0, kurang: 1, sesuai: 2, luar: 3 }[b.st]) || (TL_KAT[a.kat].order - TL_KAT[b.kat].order) || b.plan - a.plan);
      });
    },
    get tlPvr() { const st = this.tlPvrSt, a = this.tlPvrAll; return st ? a.filter(d => d.st === st) : a; },
    get tlPvrSum() {
      const all = this.tlPvrAll;
      const c = { sesuai: 0, kurang: 0, tidak: 0, luar: 0 }; all.forEach(d => c[d.st]++);
      return { ...c, plan: all.length - c.luar };
    },
    tlPvrCsv() {
      const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"', L = { sesuai: 'Sesuai', kurang: 'Kurang', tidak: 'Tidak didatangi', luar: 'Di luar plan' };
      const lines = [['Desa', 'Kecamatan', 'Kabupaten', 'Kategori', 'Di-plan', 'Dikunjungi', 'Status'].map(q).join(',')];
      this.tlPvr.forEach(d => lines.push([q(d.desa), q(d.kec), q(d.kab), q(TL_KAT[d.kat].label), d.plan, d.vis, q(L[d.st])].join(',')));
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' }));
      a.download = `Plan_vs_Realisasi_Desa_${this.cluster}_${this.tlPeriode}.csv`.replace(/\s+/g, '_'); a.click();
    },

    // ── SF DJP per hari (tanggal = tanggal terpilih di Garis tanggal) ──
    get tlSfDayAll() {
      const t = this.tlSel; if (!t) return [];
      const U = v => String(v || '').trim().toUpperCase();
      const kabs = (CLUSTER[this.cluster]?.kab || []).map(k => k.toUpperCase());
      const m = {};
      const get = (u, nama) => m[u] || (m[u] = { u, nama: nama || u, plan: false, desa: [], planDesa: [], pk: new Set(), vk: new Set() });
      this.tlClusterRows.forEach(r => { if (r.tgl !== t) return; const x = get(U(r.username_sf), r.nama_sf), d = `${r.desa} (${r.kec})`; x.plan = true; x.pk.add(tlKey(r.kec, r.desa)); if (!x.planDesa.includes(d)) x.planDesa.push(d); });
      this.tlReal.forEach(r => {
        const kab = U(r.kab); if (r.tgl !== t || !kabs.includes(kab) || (this.tlKab && kab !== U(this.tlKab)) || (this.tlSf && U(r.username_sf) !== U(this.tlSf))) return;
        const x = get(U(r.username_sf), r.nama_sf), d = `${r.desa} (${r.kec})`; x.vk.add(tlKey(r.kec, r.desa)); if (!x.desa.includes(d)) x.desa.push(d);
      });
      const O = { tidak: 0, beda: 1, djp: 2, luar: 3 };
      return Object.values(m).map(x => ({ ...x, st: !x.plan ? 'luar' : !x.desa.length ? 'tidak' : [...x.vk].some(k => x.pk.has(k)) ? 'djp' : 'beda' }))
        .sort((a, b) => O[a.st] - O[b.st] || a.nama.localeCompare(b.nama));
    },
    get tlSfDay() { const st = this.tlSfSt, a = this.tlSfDayAll; return st ? a.filter(x => x.st === st) : a; },
    get tlSfDaySum() { const c = { djp: 0, beda: 0, tidak: 0, luar: 0 }; this.tlSfDayAll.forEach(x => c[x.st]++); return { ...c, plan: c.djp + c.beda + c.tidak }; },
    tlSfDayCsv() {
      const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"', L = { djp: 'DJP sesuai plan', beda: 'DJP di luar desa plan', tidak: 'Tidak DJP', luar: 'DJP tanpa plan' };
      const lines = [['Tanggal', 'Nama SF', 'Kode SF', 'Desa di plan', 'Status', 'Desa yang dikunjungi'].map(q).join(',')];
      this.tlSfDay.forEach(x => lines.push([q(this.tlSel), q(x.nama), q(x.u), q(x.planDesa.join('; ') || 'Tanpa plan'), q(L[x.st]), q(x.desa.join('; '))].join(',')));
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' }));
      a.download = `SF_DJP_${this.cluster}_${this.tlSel}.csv`.replace(/\s+/g, '_'); a.click();
    },

    get tlSelDay() {
      return this.tlDays.find(d => d.tgl === this.tlSel) || null;
    },

    // Ringkasan bulan: desa unik per kategori yang sudah diplan vs total desa kategori itu
    get tlSummary() {
      const km = this.tlKatMap;
      const planned = {};
      this.tlClusterRows.forEach(r => {
        const k = tlKey(r.kec, r.desa);
        (planned[k] = planned[k] || { n: 0 }).n++;
      });
      const total = { prioritas: 0, strategis: 0, cadangan: 0, skip: 0 };
      Object.values(km).forEach(v => {
        if (this.tlKab && v.kab !== this.tlKab.toUpperCase()) return;
        total[v.kat]++;
      });
      const done = { prioritas: 0, strategis: 0, cadangan: 0, skip: 0, lain: 0 };
      Object.keys(planned).forEach(k => { done[km[k]?.kat || 'lain']++; });
      const desaTotal = Object.keys(planned).length;
      return ['prioritas', 'strategis', 'cadangan', 'skip'].map(id => ({
        id, ...TL_KAT[id], done: done[id], total: total[id],
        pct: total[id] ? Math.round(done[id] / total[id] * 100) : 0,
        share: desaTotal ? Math.round(done[id] / desaTotal * 100) : 0,
      })).concat(done.lain ? [{ id: 'lain', ...TL_KAT.lain, done: done.lain, total: null, pct: 0, share: desaTotal ? Math.round(done.lain / desaTotal * 100) : 0 }] : []);
    },

    get tlTotals() {
      const rows = this.tlClusterRows;
      return {
        desa: new Set(rows.map(r => tlKey(r.kec, r.desa))).size,
        odp: rows.length,
        hari: new Set(rows.map(r => r.tgl)).size,
        sf: new Set(rows.map(r => r.username_sf)).size,
      };
    },

    // Desa Prioritas yang belum diplan sama sekali bulan ini (urut skor)
    get tlBelumDisentuh() {
      if (this.tlSf) return [];
      const planned = new Set(this.tlClusterRows.map(r => tlKey(r.kec, r.desa)));
      return Object.entries(this.tlKatMap)
        .filter(([k, v]) => v.kat === 'prioritas' && !planned.has(k) &&
                            (!this.tlKab || v.kab === this.tlKab.toUpperCase()))
        .map(([k, v]) => ({ key: k, ...v }))
        .sort((a, b) => b.skor - a.skor);
    },

    tlFmtTgl(tgl) {
      if (!tgl) return '';
      const dt = new Date(tgl + 'T00:00:00');
      return dt.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    },

    tlStep(dir) {
      const days = this.tlDays;
      const i = days.findIndex(d => d.tgl === this.tlSel);
      const j = Math.min(Math.max(i + dir, 0), days.length - 1);
      this.tlSel = days[j].tgl;
      this.$nextTick(() => {
        const el = document.querySelector('.tl-day.is-sel');
        if (el) el.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
      });
    },
  };
}
