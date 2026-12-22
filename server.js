// Glow Routine server: Instagram sign-in, partner pairing, shared schedule, backup ring pushes.
// No dependencies. Node 20+.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';

const env = process.env;
const PORT = Number(env.PORT || 8080);
const PUBLIC_URL = (env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const DATA_FILE = env.DATA_FILE || './data.json';
const IG_ID = env.IG_APP_ID || '';
const IG_SECRET = env.IG_APP_SECRET || '';
const IG_ON = !!(IG_ID && IG_SECRET);
const ALLOW_UNVERIFIED = env.ALLOW_UNVERIFIED === '1';   // dev only: skip Instagram check
const APP_SCHEME = env.APP_SCHEME || 'glowroutine';
const PUSH_URL = env.EXPO_PUSH_URL || 'https://exp.host/--/api/v2/push/send';
const STEP_MS = Number(env.RING_STEP_MS || 30000);
const REPEATS = 6;                                         // 6 x 30 s = 3 minutes
const TICK_MS = Number(env.SCHED_TICK_MS || 10000);

/* ---------- storage ---------- */
let db = { users: {}, couples: {}, nonces: {}, fired: {} };
try { db = { ...db, ...JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) }; } catch { /* first run */ }
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { try { fs.writeFileSync(DATA_FILE, JSON.stringify(db)); } catch (e) { console.error('save failed', e.message); } }, 300);
}
const rid = (n = 24) => crypto.randomBytes(n).toString('hex');
const norm = (h) => String(h || '').trim().replace(/^@/, '').toLowerCase();
const validHandle = (h) => /^[a-z0-9._]{1,30}$/.test(h);
const DEFAULT_SCHEDULE = { acts: { bath: { time: '07:00', on: true }, walk: { time: '17:30', on: true } }, skipped: {} };

function validSchedule(s) {
  if (!s || typeof s !== 'object') return false;
  for (const a of ['bath', 'walk']) {
    const x = s.acts?.[a];
    if (!x || typeof x.on !== 'boolean' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(x.time)) return false;
  }
  if (s.skipped && typeof s.skipped !== 'object') return false;
  return Object.keys(s.skipped || {}).length < 2000;
}

/* ---------- pairing ---------- */
function findByHandle(h) { return Object.values(db.users).find((u) => u.handle === h); }
function partnerOf(u) {
  if (!u.handle || !u.partnerHandle) return null;
  const p = findByHandle(u.partnerHandle);
  return p && p.partnerHandle === u.handle ? p : null;
}
function ensureCouple(u) {
  const p = partnerOf(u);
  if (!p) { u.coupleId = null; return null; }
  if (u.coupleId && db.couples[u.coupleId] && p.coupleId === u.coupleId) return db.couples[u.coupleId];
  const id = rid(8);
  db.couples[id] = { id, members: [u.id, p.id], schedule: structuredClone(DEFAULT_SCHEDULE), version: 1 };
  u.coupleId = p.coupleId = id;
  return db.couples[id];
}

/* ---------- push ---------- */
async function push(messages) {
  const list = messages.filter((m) => m.to);
  if (!list.length) return;
  try {
    const r = await fetch(PUSH_URL, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(list) });
    if (!r.ok) console.error('push failed', r.status);
  } catch (e) { console.error('push error', e.message); }
}

/* ---------- Instagram ---------- */
async function igExchange(code) {
  const form = new URLSearchParams({ client_id: IG_ID, client_secret: IG_SECRET, grant_type: 'authorization_code', redirect_uri: `${PUBLIC_URL}/auth/instagram/callback`, code });
  const r = await fetch('https://api.instagram.com/oauth/access_token', { method: 'POST', body: form });
  const j = await r.json();
  const token = j.access_token || j.data?.[0]?.access_token;
  if (!token) throw new Error(j.error_message || 'token exchange failed');
  const me = await (await fetch(`https://graph.instagram.com/me?fields=user_id,username&access_token=${encodeURIComponent(token)}`)).json();
  if (!me.username) throw new Error('could not read username');
  return norm(me.username);
}

/* ---------- http ---------- */
function send(res, code, body, headers = {}) {
  res.writeHead(code, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve) => {
    let b = ''; req.on('data', (c) => { b += c; if (b.length > 200000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
  });
}
function authUser(req) {
  const t = (req.headers.authorization || '').replace(/^Bearer /, '');
  return Object.values(db.users).find((u) => u.token === t) || null;
}
function view(u) {
  const p = partnerOf(u); const c = p ? ensureCouple(u) : null;
  if (c) u.syncedVersion = c.version;
  return {
    user: { id: u.id, handle: u.handle || null, verified: !!u.verified, partnerHandle: u.partnerHandle || null },
    paired: !!p,
    partner: p ? { handle: p.handle } : null,
    couple: c ? { version: c.version, schedule: c.schedule } : null,
    instagramEnabled: IG_ON,
    devMode: !IG_ON && ALLOW_UNVERIFIED,
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, PUBLIC_URL);
  const path = url.pathname;
  try {
    if (path === '/health') return send(res, 200, { ok: true, instagram: IG_ON });

    if (path === '/api/register' && req.method === 'POST') {
      const b = await readBody(req);
      const u = { id: rid(8), token: rid(), pushToken: b.pushToken || null, tz: b.tz || 'UTC', handle: null, verified: false, partnerHandle: null, coupleId: null, syncedVersion: 0 };
      db.users[u.id] = u; save();
      return send(res, 200, { token: u.token, ...view(u) });
    }

    if (path === '/auth/instagram/start') {
      const u = Object.values(db.users).find((x) => x.token === url.searchParams.get('token'));
      if (!u || !IG_ON) return send(res, 400, { error: 'Instagram sign-in is not set up on this server.' });
      const nonce = rid(16); db.nonces[nonce] = { uid: u.id, at: Date.now() };
      const q = new URLSearchParams({ client_id: IG_ID, redirect_uri: `${PUBLIC_URL}/auth/instagram/callback`, response_type: 'code', scope: 'instagram_business_basic', state: nonce });
      res.writeHead(302, { location: `https://www.instagram.com/oauth/authorize?${q}` }); return res.end();
    }
    if (path === '/auth/instagram/callback') {
      const n = db.nonces[url.searchParams.get('state')]; delete db.nonces[url.searchParams.get('state')];
      const back = (qs) => { res.writeHead(302, { location: `${APP_SCHEME}://linked?${qs}` }); res.end(); };
      if (!n || Date.now() - n.at > 600000) return back('error=expired');
      const code = url.searchParams.get('code');
      if (!code) return back('error=denied');
      try {
        const handle = await igExchange(code.replace(/#_$/, ''));
        const u = db.users[n.uid];
        const other = findByHandle(handle);
        if (other && other.id !== u.id) { other.handle = null; other.verified = false; other.coupleId = null; }
        u.handle = handle; u.verified = true; save();
        return back(`handle=${encodeURIComponent(handle)}`);
      } catch (e) { console.error('instagram', e.message); return back('error=failed'); }
    }

    if (path.startsWith('/api/')) {
      const u = authUser(req);
      if (!u) return send(res, 401, { error: 'unauthorized' });

      if (path === '/api/me' && req.method === 'GET') { const v = view(u); save(); return send(res, 200, v); }

      if (path === '/api/device' && req.method === 'PUT') {
        const b = await readBody(req);
        if (b.pushToken !== undefined) u.pushToken = b.pushToken; if (b.tz) u.tz = String(b.tz); save();
        return send(res, 200, { ok: true });
      }
      if (path === '/api/handle' && req.method === 'POST') {          // dev only
        if (IG_ON || !ALLOW_UNVERIFIED) return send(res, 403, { error: 'Use Instagram sign-in.' });
        const h = norm((await readBody(req)).handle);
        if (!validHandle(h)) return send(res, 400, { error: 'Use letters, numbers, . or _ only.' });
        const other = findByHandle(h);
        if (other && other.id !== u.id) return send(res, 409, { error: 'That handle is taken.' });
        u.handle = h; u.verified = false; save(); return send(res, 200, view(u));
      }
      if (path === '/api/handle' && req.method === 'DELETE') {
        u.handle = null; u.verified = false; u.coupleId = null; save(); return send(res, 200, view(u));
      }
      if (path === '/api/partner' && req.method === 'POST') {
        const h = norm((await readBody(req)).handle);
        if (!validHandle(h)) return send(res, 400, { error: 'Use letters, numbers, . or _ only.' });
        if (!u.handle) return send(res, 400, { error: 'Link your own Instagram first.' });
        if (h === u.handle) return send(res, 400, { error: 'Enter your partner\u2019s account, not yours.' });
        u.partnerHandle = h; u.coupleId = null;
        const wasPaired = !!partnerOf(u); ensureCouple(u); save();
        const p = partnerOf(u);
        if (p && !wasPaired) push([{ to: p.pushToken, title: 'You\u2019re linked', body: `@${u.handle} linked you. Alarms now ring on both phones.`, data: { type: 'sync' }, sound: 'default' }]);
        return send(res, 200, view(u));
      }
      if (path === '/api/partner' && req.method === 'DELETE') {
        const p = partnerOf(u);
        u.partnerHandle = null; u.coupleId = null; if (p) p.coupleId = null; save();
        if (p) push([{ to: p.pushToken, title: 'Partner unlinked', body: `@${u.handle} unlinked. Your alarms now ring on this phone only.`, data: { type: 'sync' } }]);
        return send(res, 200, view(u));
      }
      if (path === '/api/schedule' && req.method === 'PUT') {
        const c = partnerOf(u) && ensureCouple(u);
        if (!c) return send(res, 409, { error: 'not paired' });
        const b = await readBody(req);
        if (!validSchedule(b.schedule)) return send(res, 400, { error: 'bad schedule' });
        c.schedule = { acts: b.schedule.acts, skipped: b.schedule.skipped || {} };
        c.version += 1; u.syncedVersion = c.version; save();
        const p = partnerOf(u);
        push([{ to: p?.pushToken, title: 'Alarm settings changed', body: `@${u.handle} updated the shared alarms.`, data: { type: 'sync' }, sound: 'default' }]);
        return send(res, 200, { version: c.version });
      }
    }
    send(res, 404, { error: 'not found' });
  } catch (e) { console.error(e); send(res, 500, { error: 'server error' }); }
});

/* ---------- backup ring ----------
   Phones schedule their own alarms from the shared schedule. If a phone has not opened
   the app since the schedule changed, its local alarms may be stale, so the server rings it. */
function localParts(tz, d = new Date()) {
  let f;
  try { f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }); }
  catch { f = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }); }
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  const hh = p.hour === '24' ? '00' : p.hour;
  return { date: `${p.year}-${p.month}-${p.day}`, hm: `${hh}:${p.minute}` };
}
export function tickSchedules(now = new Date()) {
  for (const c of Object.values(db.couples)) {
    for (const uid of c.members) {
      const u = db.users[uid]; if (!u || !u.pushToken || u.syncedVersion >= c.version) continue;
      const { date, hm } = localParts(u.tz, now);
      for (const a of ['bath', 'walk']) {
        const act = c.schedule.acts[a];
        if (!act.on || act.time !== hm || c.schedule.skipped?.[`${date}:${a}`]) continue;
        const id = `${u.id}:${date}:${a}`;
        if (db.fired[id]) continue; db.fired[id] = Date.now();
        const start = Date.now();
        const title = a === 'bath' ? 'Time for your bath' : 'Time to move';
        for (let i = 0; i < REPEATS; i++) {
          setTimeout(() => push([{ to: u.pushToken, title, body: 'Shared alarm', sound: 'alarm.wav', channelId: 'alarm', priority: 'high', data: { act: a, group: date + a, start } }]), i * STEP_MS);
        }
      }
    }
  }
  for (const k of Object.keys(db.fired)) if (Date.now() - db.fired[k] > 864e5) delete db.fired[k];
  for (const k of Object.keys(db.nonces)) if (Date.now() - db.nonces[k].at > 600000) delete db.nonces[k];
}

export function start(port = PORT) {
  const timer = setInterval(() => tickSchedules(), TICK_MS);
  return new Promise((resolve) => server.listen(port, () => { console.log(`Glow server on :${port} (instagram ${IG_ON ? 'on' : 'off'})`); resolve({ server, timer }); }));
}
if (import.meta.url === `file://${process.argv[1]}`) start();
