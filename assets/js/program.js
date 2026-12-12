// ════════════════════════════════════════════════════════════════
//  PROGRAM INSENTIF — HITS, YES, Winning City (Telkomsel One), SATU
//  Dihitung dari data order (allRows, baris "Unik", semua kabupaten) + Update SF (sfMaster)
//  + jumlah homepass yang divisit per SF (DJP_Realisasi_Homepass).
// ════════════════════════════════════════════════════════════════

// TL → cluster. SF dari TL lain tidak ikut.
const PROG_TL_CLUSTER = {
  'ANDRES WELSEN':   'Lampung Barat',
  'AGUS SETIAWAN':   'Way Kanan',
  'RISKI ARIANSYAH': 'Way Kanan',
};

// SF teritory (program YES; dikecualikan dari HITS)
const PROG_SF_TERITORY = [
  // Lampung Barat
  'SPLZN98', 'RAH7205185', 'RIK7122582', 'EKA5124600', 'SPAEM39',
  // Way Kanan
  'FER9891778', 'PAN8939201', 'TRI3368067', 'MUH6936887', 'ADI9073119', 'AGU9138955',
];

const PROG_INFO = {
  hits: {
    nama: 'HITS — High Speed IndiHome Top Sales',
    periode: '4–22 Desember 2026', reAwal: '20261204', reAkhir: '20261222', psAkhir: '20261225',
    peserta: 'Semua Sales Force kecuali SF teritory',
    syarat: 'RE IndiHome atau Telkomsel One dengan kecepatan minimal 100 Mbps selama periode program, dan sudah PS paling lambat 25 Desember 2026.',
    tier: [[20, 500000], [10, 200000], [5, 100000]],
    bayar: 'Saldo e-wallet DANA / OVO / GoPay setelah rekon',
  },
  yes: {
    nama: 'YES — Year End Special Insentif',
    periode: '1–22 Desember 2026', reAwal: '20261201', reAkhir: '20261222', psAkhir: '20261225',
    peserta: 'SF teritory',
    syarat: 'RE semua produk selama periode program, dan sudah PS paling lambat 25 Desember 2026.',
    tier: [[30, 350000], [20, 200000], [10, 75000]],
    bayar: 'Poin Digipos',
  },
  wc: {
    nama: 'Winning City with Telkomsel One',
    periode: 'November–Desember 2026 (dihitung per bulan)',
    peserta: 'Semua Sales Force',
    syarat: 'PS Telkomsel One per bulan (termasuk paket Internet 30 Mbps). Ambang: 15, 20, dan 25 PS. Peringkat dihitung se-Area Sumatera; bila PS sama, ditentukan dari ARPU tertinggi.',
    bayar: 'LinkAja, per bulan pada periode berikutnya',
  },
  satu: {
    nama: 'SATU — Sales Tumbuh Leader Unggul',
    periode: 'Desember 2026',
    peserta: 'Team Leader',
    syarat: 'SF dengan PS November di bawah 10 harus PS Desember minimal 10; SF dengan PS November minimal 10 harus naik minimal 1. Ditambah DJP (homepass yang divisit) minimal 60 titik di Desember.',
    bayar: 'Rp100.000 × jumlah SF yang lolos, ditransfer ke Team Leader',
  },
};

function progYmd(v) { const s = String(v || '').replace(/\D/g, ''); return s.length === 8 ? s : ''; }
function progRupiah(n) { return 'Rp' + Number(n || 0).toLocaleString('id-ID'); }
function progTglPendek(ymd) { return ymd ? ymd.slice(6, 8) + '/' + ymd.slice(4, 6) : ''; }

// Telkomsel One: kategori "Tsel One", atau "Internet 30 Mbps" (tercatat Indihome Reguler 30 Mbps, belum di-flag)
function progIsTselOne(r) {
  const kat = String(r[C.PRODUK_KAT] || '').trim().toLowerCase(), sp = String(r[C.SPEED] || '').trim();
  return kat === 'tsel one' || (kat === 'indihome reguler' && sp === '30');
}
function progSpeed(r) { return parseInt(String(r[C.SPEED] || '').replace(/\D/g, ''), 10) || 0; }
function progBatal(r) { const f = String(r[C.STATUS_FNL] || '').toUpperCase(); return f.includes('CANCEL') || f.includes('BATAL'); }

// Tingkat hadiah: tier = [[minimal, hadiah], ...] urut dari terbesar
function progTier(n, tier) {
  const t = tier.find(([min]) => n >= min);
  const naik = [...tier].reverse().find(([min]) => n < min);
  return { hadiah: t ? t[1] : 0, tingkat: t ? '≥ ' + t[0] : '-', kurang: naik ? naik[0] - n : 0, target: naik ? naik[0] : null };
}

// Daftar SF aktif per cluster dari Update SF (kolom: 1 Nama, 2 Kode, 9 Team Leader, 16 Status, 17 Keterangan)
function progSfList(sfMaster, cluster) {
  const out = [], seen = new Set();
  (sfMaster || []).forEach(row => {
    const st = String(row[16] || '').trim().toUpperCase();
    if (st !== 'ACTIVE' && st !== 'AKTIF') return;
    const tl = String(row[9] || '').trim().toUpperCase(), cl = PROG_TL_CLUSTER[tl];
    if (!cl || (cluster && cl !== cluster)) return;
    const code = String(row[2] || '').trim(); if (!code || seen.has(code)) return; seen.add(code);
    const nama = String(row[1] || '').trim();
    if (/TECHNICIAN/i.test(nama)) return;
    out.push({ code, nama, tl: String(row[9] || '').trim(), jenis: String(row[17] || '').trim(), teritory: PROG_SF_TERITORY.includes(code) });
  });
  return out;
}

// Indeks order per SF (baris Unik saja), sekali hitung
function progOrderBySf(allRows) {
  const m = {};
  (allRows || []).forEach(r => {
    if (String(r[C.DEDUP] || '').trim() !== 'Unik') return;
    const code = String(r[C.CODE_SF] || '').trim(); if (!code) return;
    (m[code] = m[code] || []).push(r);
  });
  return m;
}

// HITS / YES: RE dalam periode → sudah PS ≤ batas (dihitung), belum PS (masih bisa), batal
function progReProgram(rows, info, saring) {
  let ps = 0, belum = 0, batal = 0, lewat = 0;
  (rows || []).forEach(r => {
    const re = progYmd(r[C.DATE_RE]);
    if (!re || re < info.reAwal || re > info.reAkhir || !String(r[C.VAL_RE] || '').trim()) return;
    if (saring && !saring(r)) return;
    const p = progYmd(r[C.DATE_PS]), sudah = p && String(r[C.VAL_PS] || '').trim();
    if (sudah && p <= info.psAkhir) ps++;
    else if (sudah) lewat++;
    else if (progBatal(r)) batal++;
    else belum++;
  });
  return { ps, belum, batal, lewat };
}

function programCompute(app) {
  const cluster = app.cluster, sfs = progSfList(app.sfMaster, cluster), by = progOrderBySf(app.allRows);
  const hariIni = new Date(), ymdHariIni = '' + hariIni.getFullYear() + String(hariIni.getMonth() + 1).padStart(2, '0') + String(hariIni.getDate()).padStart(2, '0');

  // ── HITS ──
  const hits = sfs.filter(s => !s.teritory).map(s => {
    const c = progReProgram(by[s.code], PROG_INFO.hits, r => progSpeed(r) >= 100);
    const t = progTier(c.ps, PROG_INFO.hits.tier), pot = progTier(c.ps + c.belum, PROG_INFO.hits.tier);
    return { ...s, ...c, ...t, potensi: pot.hadiah };
  }).sort((a, b) => b.ps - a.ps || b.belum - a.belum || a.nama.localeCompare(b.nama));

  // ── YES ──
  const yes = sfs.filter(s => s.teritory).map(s => {
    const c = progReProgram(by[s.code], PROG_INFO.yes, null);
    const t = progTier(c.ps, PROG_INFO.yes.tier), pot = progTier(c.ps + c.belum, PROG_INFO.yes.tier);
    return { ...s, ...c, ...t, potensi: pot.hadiah };
  }).sort((a, b) => b.ps - a.ps || b.belum - a.belum || a.nama.localeCompare(b.nama));

  // ── Winning City (PS Telkomsel One per bulan) ──
  const bln = app.progWcBulan || '202612';
  const wc = sfs.map(s => {
    let ps = 0, arpu = 0;
    (by[s.code] || []).forEach(r => {
      const p = progYmd(r[C.DATE_PS]);
      if (!p || !p.startsWith(bln) || !String(r[C.VAL_PS] || '').trim() || !progIsTselOne(r)) return;
      ps++;
    });
    const kat = ps >= 25 ? 'Racing Top 1–5' : ps >= 20 ? 'Racing Top 6–15' : ps >= 15 ? 'Racing Top 16–50' : '';
    const target = ps >= 25 ? null : ps >= 20 ? 25 : ps >= 15 ? 20 : 15;
    return { ...s, ps, kat, target, kurang: target ? target - ps : 0 };
  }).sort((a, b) => b.ps - a.ps || a.nama.localeCompare(b.nama));

  // ── SATU (per TL) ──
  const visit = app.progVisit || {};
  const satuSf = sfs.map(s => {
    let nov = 0, des = 0;
    (by[s.code] || []).forEach(r => {
      const p = progYmd(r[C.DATE_PS]); if (!p || !String(r[C.VAL_PS] || '').trim()) return;
      if (p.startsWith('202611')) nov++; else if (p.startsWith('202612')) des++;
    });
    const ambang = nov < 10 ? 10 : nov + 1, djp = visit[s.code] || 0;
    const lolosPs = des >= ambang, lolosDjp = djp >= 60;
    return { ...s, nov, des, ambang, kurangPs: Math.max(0, ambang - des), djp, kurangDjp: Math.max(0, 60 - djp), lolosPs, lolosDjp, lolos: lolosPs && lolosDjp };
  });
  const satu = Object.keys(PROG_TL_CLUSTER).filter(tl => !cluster || PROG_TL_CLUSTER[tl] === cluster).map(tl => {
    const anggota = satuSf.filter(s => s.tl.toUpperCase() === tl).sort((a, b) => (b.lolos - a.lolos) || (a.kurangPs + a.kurangDjp) - (b.kurangPs + b.kurangDjp) || a.nama.localeCompare(b.nama));
    const lolos = anggota.filter(s => s.lolos).length;
    return { tl, anggota, lolos, reward: lolos * 100000 };
  }).filter(g => g.anggota.length);

  const sum = (arr, k) => arr.reduce((t, x) => t + (x[k] || 0), 0);
  return {
    hits, yes, wc, satu, ymdHariIni,
    ringkas: {
      hits: { peserta: hits.length, dapat: hits.filter(x => x.hadiah > 0).length, total: sum(hits, 'hadiah'), potensi: sum(hits, 'potensi'), re: sum(hits, 'ps'), belum: sum(hits, 'belum') },
      yes:  { peserta: yes.length,  dapat: yes.filter(x => x.hadiah > 0).length,  total: sum(yes, 'hadiah'),  potensi: sum(yes, 'potensi'),  re: sum(yes, 'ps'),  belum: sum(yes, 'belum') },
      wc:   { peserta: wc.length, lolos: wc.filter(x => x.kat).length, top5: wc.filter(x => x.ps >= 25).length, top15: wc.filter(x => x.ps >= 20 && x.ps < 25).length, top50: wc.filter(x => x.ps >= 15 && x.ps < 20).length, ps: sum(wc, 'ps') },
      satu: { tl: satu.length, sf: sum(satu.map(g => ({ n: g.anggota.length })), 'n'), lolos: sum(satu, 'lolos'), total: sum(satu, 'reward') },
    },
  };
}
