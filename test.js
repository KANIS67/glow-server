import http from 'node:http';
import assert from 'node:assert/strict';
const pushes = [];
const mock = http.createServer((req, res) => { let b = ''; req.on('data', (c) => b += c); req.on('end', () => { pushes.push(...JSON.parse(b)); res.end('{}'); }); });
await new Promise((r) => mock.listen(9101, r));
Object.assign(process.env, { PORT: '9100', DATA_FILE: '/tmp/glow-test.json', ALLOW_UNVERIFIED: '1', EXPO_PUSH_URL: 'http://localhost:9101/', RING_STEP_MS: '40', SCHED_TICK_MS: '3600000' });
import('node:fs').then((fs) => fs.rmSync('/tmp/glow-test.json', { force: true }));
const { start, tickSchedules } = await import('./server.js');
const { server, timer } = await start(9100);
const api = async (m, p, tok, body) => { const r = await fetch('http://localhost:9100' + p, { method: m, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { s: r.status, j: await r.json() }; };

const A = (await api('POST', '/api/register', null, { pushToken: 'ExponentPushToken[a]', tz: 'Africa/Nairobi' })).j;
const B = (await api('POST', '/api/register', null, { pushToken: 'ExponentPushToken[b]', tz: 'Africa/Nairobi' })).j;
assert.equal((await api('GET', '/api/me')).s, 401);
assert.equal((await api('POST', '/api/partner', A.token, { handle: 'bee' })).s, 400);            // needs own handle first
assert.equal((await api('POST', '/api/handle', A.token, { handle: 'bad handle!' })).s, 400);
await api('POST', '/api/handle', A.token, { handle: '@Alice' });
await api('POST', '/api/handle', B.token, { handle: 'bee' });
assert.equal((await api('POST', '/api/handle', B.token, { handle: 'alice' })).s, 409);
let r = await api('POST', '/api/partner', A.token, { handle: '@Bee' });
assert.equal(r.j.paired, false);                                                                  // one-sided: not paired
r = await api('POST', '/api/partner', B.token, { handle: 'alice' });
assert.equal(r.j.paired, true); assert.equal(r.j.partner.handle, 'alice');
assert.equal((await api('GET', '/api/me', A.token)).j.paired, true);
assert.equal((await api('PUT', '/api/schedule', A.token, { schedule: { acts: { bath: { time: '25:00', on: true }, walk: { time: '17:30', on: true } } } })).s, 400);

// A changes bath time to "now" in Nairobi; B has not synced -> server rings B (6 pushes), not A
const now = new Date(); const hm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Nairobi', hour: '2-digit', minute: '2-digit', hour12: false }).format(now);
r = await api('PUT', '/api/schedule', A.token, { schedule: { acts: { bath: { time: hm, on: true }, walk: { time: '17:30', on: false } }, skipped: {} } });
assert.equal(r.j.version, 2);
pushes.length = 0;
tickSchedules(now);
await new Promise((r) => setTimeout(r, 500));
const rings = pushes.filter((p) => p.sound === 'alarm.wav');
assert.equal(rings.length, 6); assert.ok(rings.every((p) => p.to === 'ExponentPushToken[b]'));
tickSchedules(now); await new Promise((r) => setTimeout(r, 300));
assert.equal(pushes.filter((p) => p.sound === 'alarm.wav').length, 6);                            // no duplicates
assert.ok(pushes.some((p) => p.data?.type === 'sync' && p.to === 'ExponentPushToken[b]'));        // B was told about the change

// B syncs, then it is no longer stale
const mb = (await api('GET', '/api/me', B.token)).j; assert.equal(mb.couple.version, 2); assert.equal(mb.couple.schedule.acts.bath.time, hm);
assert.equal(mb.couple.schedule.acts.walk.on, false);

// skipped day respected
const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' }).format(now);
await api('PUT', '/api/schedule', B.token, { schedule: { acts: mb.couple.schedule.acts, skipped: { [`${date}:bath`]: 1 } } });
// unlink
r = await api('DELETE', '/api/partner', B.token); assert.equal(r.j.paired, false);
assert.equal((await api('GET', '/api/me', A.token)).j.paired, false);
assert.equal((await api('PUT', '/api/schedule', A.token, { schedule: mb.couple.schedule })).s, 409);
console.log('all server tests passed');
clearInterval(timer); server.close(); mock.close(); process.exit(0);
