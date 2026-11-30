// Rak Kopi — Cloudflare Worker
// Serves the app from ./public and provides a small API backed by Workers KV.
//
// Bindings / secrets (see README.md):
//   KV                 KV namespace (created automatically on first deploy)
//   ADMIN_PIN          secret: owner PIN used to log in
//   SESSION_SECRET     secret: long random string used to sign the login cookie
//   ANTHROPIC_API_KEY  secret (optional): enables "Imbas gambar label"
//   SCAN_MODEL         var (optional): Claude model for scanning, default claude-sonnet-5-5

const STATE_KEY = 'state';
const MAX_STATE = 2 * 1024 * 1024; // 2 MB of JSON (images are stored separately)
const MAX_IMG = 3 * 1024 * 1024;   // 3 MB per image
const SESSION_DAYS = 30;
const FIELDS = ['id', 'nama', 'roaster', 'jenis', 'asal', 'proses', 'varietal', 'roast', 'untuk', 'tarikh', 'berat', 'baki', 'nota', 'img'];
const ROASTS = ['Light', 'Light-Medium', 'Medium', 'Medium-Dark', 'Dark'];

const PROMPT = 'Anda membaca gambar beg, label atau kad maklumat biji kopi specialty. Semua gambar adalah untuk SATU biji kopi yang sama. Pulangkan JSON sahaja, tiada teks lain, dengan kunci: ' +
  '{"nama": nama kopi (biasanya negara/kawasan/ladang/lot, cth "Ethiopia Guji Hambela"), "roaster": nama syarikat roaster, "jenis": "tempatan" jika roaster dari Malaysia atau "luar" jika dari negara lain, "asal": negara dan kawasan asal kopi, "proses": cth Washed/Natural/Honey/Anaerobic, "varietal": varieti kopi, "roast": salah satu daripada ' + JSON.stringify(ROASTS) + ' atau "" jika tidak dinyatakan, "untuk": "filter" jika label sebut filter/pour-over, "espresso" jika sebut espresso, "omni" jika sebut omni atau sesuai kedua-duanya, atau "" jika tidak dinyatakan, "tarikh": tarikh roast dalam format YYYY-MM-DD atau "", "berat": berat bersih dalam gram sebagai nombor atau null, "nota": nota rasa dipisahkan koma}. ' +
  'Hanya isi apa yang jelas kelihatan dalam gambar; guna "" jika tiada. Jangan meneka. Tinggalkan nilai dalam bahasa asal label kecuali jenis, untuk dan roast.';

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
const fail = (status, error) => json({ error }, status);

const enc = new TextEncoder();
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function sign(env, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(env.SESSION_SECRET || ''), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}

function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function isOwner(req, env) {
  if (!env.SESSION_SECRET || !env.ADMIN_PIN) return false;
  const m = (req.headers.get('cookie') || '').match(/(?:^|;\s*)rk_s=([^;]+)/);
  if (!m) return false;
  const [exp, sig] = m[1].split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  return same(sig, await sign(env, 'owner.' + exp));
}

async function readState(env, req) {
  const raw = await env.KV.get(STATE_KEY);
  if (raw) return JSON.parse(raw);
  // First run: start from the bundled seed.json (exported from the Claude version).
  try {
    const r = await env.ASSETS.fetch(new Request(new URL('/seed.json', req.url)));
    if (r.ok) { const s = await r.json(); return { beans: Array.isArray(s.beans) ? s.beans : [], updated: s.updated || null, seed: true }; }
  } catch (_) {}
  return { beans: [], updated: null };
}

function clean(beans) {
  if (!Array.isArray(beans)) throw new Error('beans mesti senarai');
  return beans.filter((b) => b && typeof b === 'object' && b.nama).slice(0, 2000).map((b, i) => {
    const o = {};
    for (const k of FIELDS) {
      if (b[k] == null || b[k] === '') continue;
      o[k] = k === 'berat' || k === 'baki' ? Math.max(0, Math.round(+b[k] || 0)) : String(b[k]).slice(0, 500);
    }
    if (o.img && !/^\/img\/[\w-]+$/.test(o.img)) delete o.img; // images must be uploaded first
    o.id = /^[\w-]{1,40}$/.test(o.id || '') ? o.id : 'b' + Date.now().toString(36) + i;
    return o;
  });
}

async function scan(req, env) {
  if (!env.ANTHROPIC_API_KEY) return fail(501, 'Imbasan belum disediakan');
  const body = await req.json().catch(() => null);
  const imgs = Array.isArray(body?.images) ? body.images.filter((s) => typeof s === 'string' && /^[A-Za-z0-9+/=]+$/.test(s)).slice(0, 3) : [];
  if (!imgs.length) return fail(400, 'Tiada gambar');
  if (imgs.some((s) => s.length > 5_000_000)) return fail(413, 'Gambar terlalu besar');
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: env.SCAN_MODEL || 'claude-sonnet-5-5',
      max_tokens: 800,
      messages: [{
        role: 'user',
        content: [
          ...imgs.map((data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } })),
          { type: 'text', text: PROMPT },
        ],
      }],
    }),
  });
  const out = await r.json().catch(() => null);
  if (!r.ok) return fail(r.status === 429 ? 429 : 502, out?.error?.message || 'Ralat API Claude');
  const text = (out?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return fail(502, 'Jawapan tidak sah');
  try { return json(JSON.parse(m[0])); } catch (_) { return fail(502, 'Jawapan tidak sah'); }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;
    const method = req.method;

    // Images: public, immutable
    const im = p.match(/^\/img\/([\w-]+)$/);
    if (im && method === 'GET') {
      const { value, metadata } = await env.KV.getWithMetadata('img:' + im[1], 'arrayBuffer');
      if (!value) return new Response('Not found', { status: 404 });
      return new Response(value, { headers: { 'content-type': metadata?.type || 'image/jpeg', 'cache-control': 'public, max-age=31536000, immutable' } });
    }

    if (!p.startsWith('/api/')) return env.ASSETS.fetch(req);

    // Cross-site write protection: writes must come from this site
    if (method !== 'GET') {
      const origin = req.headers.get('origin');
      if (origin && origin !== url.origin) return fail(403, 'Asal permintaan tidak dibenarkan');
    }

    try {
      if (p === '/api/state' && method === 'GET') {
        const s = await readState(env, req);
        return json({ beans: s.beans, updated: s.updated });
      }

      if (p === '/api/me' && method === 'GET') {
        return json({ owner: await isOwner(req, env), scan: !!env.ANTHROPIC_API_KEY });
      }

      if (p === '/api/login' && method === 'POST') {
        if (!env.ADMIN_PIN || !env.SESSION_SECRET) return fail(500, 'ADMIN_PIN / SESSION_SECRET belum ditetapkan');
        const ip = req.headers.get('cf-connecting-ip') || 'x';
        const fk = 'fail:' + ip;
        const fails = Number(await env.KV.get(fk)) || 0;
        if (fails >= 5) return fail(429, 'Terlalu banyak cubaan');
        const body = await req.json().catch(() => ({}));
        if (!same(String(body.pin || ''), String(env.ADMIN_PIN))) {
          await env.KV.put(fk, String(fails + 1), { expirationTtl: 900 });
          return fail(401, 'PIN salah');
        }
        const exp = Date.now() + SESSION_DAYS * 864e5;
        const tok = exp + '.' + await sign(env, 'owner.' + exp);
        return json({ ok: true }, 200, { 'set-cookie': `rk_s=${tok}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}` });
      }

      if (p === '/api/logout' && method === 'POST') {
        return json({ ok: true }, 200, { 'set-cookie': 'rk_s=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0' });
      }

      // Everything below is owner-only
      if (!(await isOwner(req, env))) return fail(401, 'Perlu log masuk');

      if (p === '/api/state' && method === 'PUT') {
        const raw = await req.text();
        if (raw.length > MAX_STATE) return fail(413, 'Data terlalu besar');
        const body = JSON.parse(raw);
        const cur = await readState(env, req);
        if (!cur.seed && (cur.updated || null) !== (body.base || null)) return fail(409, 'Ada versi lebih baru');
        const next = { beans: clean(body.beans), updated: new Date().toISOString() };
        await env.KV.put(STATE_KEY, JSON.stringify(next));
        // Keep a dated copy as a simple history (kept 90 days)
        await env.KV.put('hist:' + next.updated, JSON.stringify(next), { expirationTtl: 90 * 86400 });
        return json({ updated: next.updated, count: next.beans.length });
      }

      if (p === '/api/img' && method === 'POST') {
        const type = (req.headers.get('content-type') || '').split(';')[0];
        if (!/^image\/(jpeg|png|webp)$/.test(type)) return fail(415, 'Jenis gambar tidak disokong');
        const buf = await req.arrayBuffer();
        if (!buf.byteLength || buf.byteLength > MAX_IMG) return fail(413, 'Gambar terlalu besar');
        const id = crypto.randomUUID();
        await env.KV.put('img:' + id, buf, { metadata: { type } });
        return json({ url: '/img/' + id });
      }

      if (p === '/api/scan' && method === 'POST') return scan(req, env);

      return fail(404, 'Tidak dijumpai');
    } catch (e) {
      return fail(500, String(e && e.message || e));
    }
  },
};
