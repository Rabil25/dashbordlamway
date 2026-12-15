// ════════════════════════════════════════════════════════════════
//  KERANGKA 5SO — SF Registered, SF Active, SF Productive, DJP, ODP
//  Dipakai PPT Laporan, Perbandingan, dan Analisa (tidak untuk ADO).
//  • SF Registered : SF berstatus ACTIVE di Update SF (teknisi ikut dihitung), cluster dari TL-nya
//  • SF Active     : SF Registered dengan minimal 1 IO di periode
//  • SF Productive : SF Registered dengan minimal 10 PS di periode
//  • DJP           : homepass yang diplan di periode dan sudah divisit (tanpa pembanding bulan lalu)
//  • ODP           : ODP dengan port tersedia minimal 1 di kabupaten cluster
//  Pembanding (SF Active/Productive): periode yang sama di bulan lalu.
// ════════════════════════════════════════════════════════════════

const SO5_TL_CLUSTER = (typeof PROG_TL_CLUSTER !== 'undefined') ? PROG_TL_CLUSTER
  : { 'ANDRES WELSEN': 'Lampung Barat', 'AGUS SETIAWAN': 'Way Kanan', 'RISKI ARIANSYAH': 'Way Kanan' };

function so5Ymd(v) { const s = String(v || '').replace(/\D/g, ''); return s.length === 8 ? +s : 0; }
function so5Iso(n) { const s = String(n); return s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8); }

// SF Registered per cluster (Update SF: 1 Nama, 2 Kode, 9 Team Leader, 16 Status)
function so5Roster(sfMaster) {
  const out = {}, seen = new Set();
  (sfMaster || []).forEach(row => {
    const st = String(row[16] || '').trim().toUpperCase();
    if (st !== 'ACTIVE' && st !== 'AKTIF') return;
    const cl = SO5_TL_CLUSTER[String(row[9] || '').trim().toUpperCase()]; if (!cl) return;
    const code = String(row[2] || '').trim().toUpperCase(); if (!code || seen.has(code)) return; seen.add(code);
    (out[cl] = out[cl] || []).push(code);
  });
  return out;
}

// W = [ymdAwal, ymdAkhir] periode ini; W0 = periode pembanding (bulan lalu)
async function so5Collect(app, W, W0) {
  const auth = { headers: { Authorization: 'Bearer ' + (app.sessionToken || localStorage.getItem('wok_token') || '') } };
  let hp = {};
  try { const d = await fetch(`/api/data?type=djp_hp_visit_sf&awal=${so5Iso(W[0])}&akhir=${so5Iso(W[1])}`, { ...auth, cache: 'no-store' }).then(r => r.json()); if (d && d.ok) hp = d; } catch (e) {}
  const v1 = hp.data || {}, pl = hp.plan || {}, ht = hp.hit || {};

  // order unik (bulan ini + bulan lalu sudah ada di allRows)
  const seen = new Set(), rows = [];
  (app.allRows || []).forEach(r => {
    if (String(r[C.DEDUP] || '').trim() !== 'Unik') return;
    const id = String(r[C.ID_ORDER] || '').trim(); if (id && seen.has(id)) return; if (id) seen.add(id);
    rows.push(r);
  });
  const per = w => {
    const m = {};
    rows.forEach(r => {
      const sf = String(r[C.CODE_SF] || '').trim().toUpperCase(); if (!sf) return;
      const io = so5Ymd(r[C.DATE_IO]), ps = so5Ymd(r[C.DATE_PS]);
      const x = m[sf] || (m[sf] = { io: 0, ps: 0 });
      if (io >= w[0] && io <= w[1] && String(r[C.VAL_IO] || '').trim()) x.io++;
      if (ps >= w[0] && ps <= w[1] && String(r[C.VAL_PS] || '').trim()) x.ps++;
    });
    return m;
  };
  const m1 = per(W), m0 = per(W0);
  const hari = w => Math.round((new Date(so5Iso(w[1])) - new Date(so5Iso(w[0]))) / 864e5) + 1;
  const prodMin = () => 10;   // SF Productive = minimal 10 PS di periode (tidak dibagi rata per hari)

  // ODP port tersedia per cluster (data ODP terbaru; tidak ada data historis → bulan lalu tidak dibandingkan)
  let odp = [];
  try { const od = await getOdpJson(); odp = Array.isArray(od) ? od : (od.data || []); } catch (e) {}

  const roster = so5Roster(app.sfMaster);
  return Object.keys(CLUSTER).map(cl => {
    const codes = roster[cl] || [], kabs = (CLUSTER[cl].kab || []).map(k => k.toUpperCase());
    const sumOf = o => codes.reduce((t, c) => t + (o[c] || 0), 0);
    const hit = (m, w) => ({
      reg: codes.length,
      act: codes.filter(c => (m[c] || {}).io > 0).length,
      prod: codes.filter(c => (m[c] || {}).ps >= prodMin(w)).length,
    });
    const odpCl = odp.filter(o => kabs.includes(String(o.kab || '').toUpperCase()));
    return { cluster: cl, cur: hit(m1, W), prev: hit(m0, W0), prodMin: prodMin(W),
      djp: { sf: codes.filter(c => (v1[c] || 0) > 0).length, plan: sumOf(pl), hit: sumOf(ht), visit: sumOf(v1) },
      odp: odpCl.filter(o => (+o.avai || 0) >= 1).length, odpTotal: odpCl.length };
  });
}

// Baris tampilan 5SO: [label, nilai, persen dari Registered, bulan lalu, perubahan]
function so5Rows(x) {
  const pct = (a, b) => b ? Math.round(a / b * 100) + '%' : '–';
  const chg = (a, b) => b ? (a - b >= 0 ? '+' : '') + Math.round((a - b) / b * 100) + '%' : '–';
  const n = v => Number(v || 0).toLocaleString('id-ID');
  const c = x.cur, p = x.prev;
  return [
    ['SF Registered', n(c.reg), '100%', n(p.reg), chg(c.reg, p.reg)],
    ['SF Active (minimal 1 IO)', n(c.act), pct(c.act, c.reg), n(p.act), chg(c.act, p.act)],
    [`SF Productive (minimal ${x.prodMin} PS)`, n(c.prod), pct(c.prod, c.reg), n(p.prod), chg(c.prod, p.prod)],
    ['Homepass DJP divisit dari yang diplan', n(x.djp.hit) + ' dari ' + n(x.djp.plan), pct(x.djp.hit, x.djp.plan), '–', '–'],
    ['ODP port tersedia', n(x.odp) + ' dari ' + n(x.odpTotal), pct(x.odp, x.odpTotal), '–', '–'],
  ];
}

// Kalimat analisa: celah terbesar di antara SO
function so5Kalimat(x) {
  const c = x.cur, pct = (a, b) => b ? Math.round(a / b * 100) : 0;
  const t = [`${x.cluster}: ${c.reg} SF terdaftar, ${c.act} aktif (${pct(c.act, c.reg)}%), ${c.prod} produktif (${pct(c.prod, c.reg)}%), ${x.djp.hit} dari ${x.djp.plan} homepass DJP yang diplan sudah divisit (${pct(x.djp.hit, x.djp.plan)}%).`];
  const gap = [['SF terdaftar belum aktif', c.reg - c.act], ['SF aktif belum produktif', c.act - c.prod], ['SF tanpa kunjungan DJP', c.reg - x.djp.sf]].sort((a, b) => b[1] - a[1])[0];
  if (gap[1] > 0) t.push(`Celah terbesar: ${gap[1]} ${gap[0]}.`);
  return t.join(' ');
}
