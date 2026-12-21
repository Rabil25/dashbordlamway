// ================================================================
//  Vercel Serverless Function – jarak lewat jalan (OSRM)
//  GET /api/osrm?pts=lng,lat;lng,lat;...   (titik pertama = rumah pelanggan, sisanya ODP)
//  Header: Authorization: Bearer <session token dari login>
//  Hasil: { ok, jarak:[meter|null per ODP], keJalanRumah, keJalanOdp:[meter] }
//  Jarak = jarak jalan + jarak rumah ke jalan + jarak ODP ke jalan.
//  Hanya koordinat yang dikirim ke server OSRM (tanpa nama/ID order).
// ================================================================
const { verifySession } = require('../lib/session');

const OSRM = (process.env.OSRM_URL || 'https://router.project-osrm.org').replace(/\/+$/, '');

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const auth = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  let ok = false;
  try { ok = !!(auth && await verifySession(auth)); } catch (e) { return res.status(503).json({ ok: false, error: 'Verifikasi sesi gagal, coba lagi.' }); }
  if (!ok) return res.status(401).json({ ok: false, error: 'Sesi tidak valid. Silakan login ulang.' });

  const pts = String(req.query.pts || '').split(';').map(s => s.split(',').map(Number)).filter(p => p.length === 2 && p.every(isFinite));
  if (pts.length < 2 || pts.length > 26) return res.status(400).json({ ok: false, error: 'Jumlah titik harus 2 sampai 26.' });
  const url = `${OSRM}/table/v1/driving/${pts.map(p => p[0].toFixed(6) + ',' + p[1].toFixed(6)).join(';')}?sources=0&annotations=distance`;
  for (let k = 0; k < 3; k++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'kala-rimba-dashboard' } });
      if (r.status === 429) { await new Promise(s => setTimeout(s, 1500)); continue; }
      const j = await r.json();
      if (j.code !== 'Ok') return res.status(502).json({ ok: false, error: 'OSRM: ' + (j.message || j.code) });
      const s0 = (j.sources[0] || {}).distance || 0;
      const keOdp = j.destinations.slice(1).map(d => d.distance || 0);
      const jarak = j.distances[0].slice(1).map((d, i) => d == null ? null : Math.round(d + s0 + keOdp[i]));
      return res.status(200).json({ ok: true, jarak, keJalanRumah: Math.round(s0), keJalanOdp: keOdp.map(Math.round) });
    } catch (e) { await new Promise(s => setTimeout(s, 1000)); }
  }
  return res.status(502).json({ ok: false, error: 'Server OSRM tidak menjawab.' });
};
