// ================================================================
//  POST /api/odp-publish  — pasang data ODP baru ke dashboard
//  Header: Authorization: Bearer <session token>  (hanya role admin)
//  Body  : gzip dari JSON { data: [ {odp, lat, lng, avai, used, occ, cluster, kab, kec, desa, tahun_odp, bulan_odp}, … ] }
//
//  Membuat dua file lalu commit SEKALIGUS ke GitHub (repo dashboard):
//    data/odp_lampung.json → master se-Lampung (semua baris)
//    data/odp.json         → hanya kabupaten cluster yang aktif di dashboard
//  Vercel otomatis memasang ulang setelah commit (± 1 menit).
//  Env wajib: GITHUB_TOKEN (fine-grained, repo dashbordlamway, Contents read & write)
// ================================================================

const zlib = require('zlib');
const { verifySession } = require('../lib/session');

const REPO = 'Rabil25/dashbordlamway', BRANCH = 'main';
const MIN_ODP = 1000;   // pengaman: tolak bila data terlalu sedikit (salah file)
// Kabupaten cluster yang AKTIF di dashboard (samakan dengan CLUSTER di assets/js/config.js)
const KAB_AKTIF = ['LAMPUNG BARAT', 'TANGGAMUS', 'PESISIR BARAT', 'LAMPUNG UTARA', 'WAY KANAN'];

async function gh(path, opt = {}) {
  const r = await fetch('https://api.github.com/repos/' + REPO + path, {
    ...opt,
    headers: { Authorization: 'Bearer ' + process.env.GITHUB_TOKEN, Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json', 'User-Agent': 'kala-rimba' },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('GitHub ' + r.status + ': ' + (j.message || ''));
  return j;
}

async function readBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  const chunks = []; for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Gunakan POST' });

  const auth = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  let user = null;
  try { user = await verifySession(auth); } catch (e) { return res.status(503).json({ ok: false, error: 'Verifikasi sesi gagal, coba lagi.' }); }
  if (!user) return res.status(401).json({ ok: false, error: 'Sesi tidak valid. Silakan login ulang.' });
  if (user.role !== 'admin') return res.status(403).json({ ok: false, error: 'Hanya admin yang boleh memasang data ODP.' });
  if (!process.env.GITHUB_TOKEN) return res.status(500).json({ ok: false, error: 'GITHUB_TOKEN belum diisi di pengaturan Vercel.' });

  let data;
  try {
    const buf = await readBody(req);
    data = JSON.parse(zlib.gunzipSync(buf).toString('utf8')).data;
  } catch (e) { return res.status(400).json({ ok: false, error: 'Data tidak terbaca: ' + e.message }); }
  if (!Array.isArray(data) || data.length < MIN_ODP)
    return res.status(400).json({ ok: false, error: `Data ODP terlalu sedikit (${(data || []).length}). Minimal ${MIN_ODP}.` });
  const bad = data.find(o => !o || !o.odp || typeof o.lat !== 'number' || typeof o.lng !== 'number' || !o.kab || !o.desa);
  if (bad) return res.status(400).json({ ok: false, error: 'Ada baris ODP tanpa koordinat/kabupaten/desa: ' + JSON.stringify(bad).slice(0, 120) });

  const updated = new Date().toISOString();
  const aktif = data.filter(o => KAB_AKTIF.includes(String(o.kab).toUpperCase()));
  const files = {
    'data/odp_lampung.json': JSON.stringify({ updated, total: data.length, data }),
    'data/odp.json': JSON.stringify({ updated, total: aktif.length, data: aktif }),
  };

  try {
    const ref = await gh('/git/ref/heads/' + BRANCH);
    const base = await gh('/git/commits/' + ref.object.sha);
    const tree = [];
    for (const [path, content] of Object.entries(files)) {
      const blob = await gh('/git/blobs', { method: 'POST', body: JSON.stringify({ content: Buffer.from(content).toString('base64'), encoding: 'base64' }) });
      tree.push({ path, mode: '100644', type: 'blob', sha: blob.sha });
    }
    const t = await gh('/git/trees', { method: 'POST', body: JSON.stringify({ base_tree: base.tree.sha, tree }) });
    const c = await gh('/git/commits', { method: 'POST', body: JSON.stringify({
      message: `Perbarui data ODP dari halaman Konversi ODP (${aktif.length.toLocaleString('id')} ODP cluster aktif, ${data.length.toLocaleString('id')} se-Lampung) oleh ${user.username}`,
      tree: t.sha, parents: [ref.object.sha] }) });
    await gh('/git/refs/heads/' + BRANCH, { method: 'PATCH', body: JSON.stringify({ sha: c.sha }) });
    return res.status(200).json({ ok: true, commit: c.sha.slice(0, 7), aktif: aktif.length, total: data.length });
  } catch (e) {
    console.error('odp-publish:', e.message);
    return res.status(502).json({ ok: false, error: 'Gagal menyimpan ke GitHub: ' + e.message });
  }
};
