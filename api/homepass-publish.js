// ================================================================
//  POST /api/homepass-publish — pasang data homepass baru (admin saja)
//  Body: gzip dari JSON { files: { '<slug cluster>': { updated, sumber, odp, homepass, data:{ODP:[[id,lat,lng],…]} } } }
//  Commit data/homepass/<slug>.json sekaligus ke GitHub. Env wajib: GITHUB_TOKEN.
// ================================================================
const zlib = require('zlib');
const { verifySession } = require('../lib/session');
const REPO = 'Rabil25/dashbordlamway', BRANCH = 'main';
const SLUG_OK = ['lampung-barat', 'way-kanan'];   // samakan dengan cluster aktif di assets/js/config.js
const MIN_HP = 10000;                              // pengaman per cluster: tolak bila terlalu sedikit (salah file)

async function gh(path, opt = {}) {
  const r = await fetch('https://api.github.com/repos/' + REPO + path, { ...opt,
    headers: { Authorization: 'Bearer ' + process.env.GITHUB_TOKEN, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'kala-rimba' } });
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
  if (user.role !== 'admin') return res.status(403).json({ ok: false, error: 'Hanya admin yang boleh memasang data homepass.' });
  if (!process.env.GITHUB_TOKEN) return res.status(500).json({ ok: false, error: 'GITHUB_TOKEN belum diisi di pengaturan Vercel.' });

  let files;
  try { files = JSON.parse(zlib.gunzipSync(await readBody(req)).toString('utf8')).files; }
  catch (e) { return res.status(400).json({ ok: false, error: 'Data tidak terbaca: ' + e.message }); }
  const ent = Object.entries(files || {});
  if (!ent.length) return res.status(400).json({ ok: false, error: 'Tidak ada data homepass.' });
  let total = 0;
  for (const [sl, f] of ent) {
    if (!SLUG_OK.includes(sl)) return res.status(400).json({ ok: false, error: 'Cluster tidak dikenal: ' + sl });
    const n = Object.values((f && f.data) || {}).reduce((s, v) => s + (Array.isArray(v) ? v.length : 0), 0);
    if (n < MIN_HP) return res.status(400).json({ ok: false, error: `Homepass cluster ${sl} terlalu sedikit (${n}). Minimal ${MIN_HP}.` });
    total += n;
  }
  try {
    const ref = await gh('/git/ref/heads/' + BRANCH);
    const base = await gh('/git/commits/' + ref.object.sha);
    const tree = [];
    for (const [sl, f] of ent) {
      const blob = await gh('/git/blobs', { method: 'POST', body: JSON.stringify({ content: Buffer.from(JSON.stringify(f)).toString('base64'), encoding: 'base64' }) });
      tree.push({ path: 'data/homepass/' + sl + '.json', mode: '100644', type: 'blob', sha: blob.sha });
    }
    const t = await gh('/git/trees', { method: 'POST', body: JSON.stringify({ base_tree: base.tree.sha, tree }) });
    const c = await gh('/git/commits', { method: 'POST', body: JSON.stringify({
      message: `Perbarui data homepass dari halaman Konversi ODP (${total.toLocaleString('id')} homepass) oleh ${user.username}`, tree: t.sha, parents: [ref.object.sha] }) });
    await gh('/git/refs/heads/' + BRANCH, { method: 'PATCH', body: JSON.stringify({ sha: c.sha }) });
    return res.status(200).json({ ok: true, commit: c.sha.slice(0, 7), homepass: total });
  } catch (e) {
    console.error('homepass-publish:', e.message);
    return res.status(502).json({ ok: false, error: 'Gagal menyimpan ke GitHub: ' + e.message });
  }
};
