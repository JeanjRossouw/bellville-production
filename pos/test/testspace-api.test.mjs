// The owner's test business: a login of its own, a space of its own, never expires, marked TEST.
// (was: Factory Manager POS: a business signs up and pays.) A new login starts a
// business (its own space, a 14-day trial, the person as owner); a login that
// already belongs to a business cannot start another; the subscription's
// standing (trial, days left, the price); checkout needs PayFast and the
// owner; once the trial runs out unpaid the business reads but cannot write,
// signing in still works and the schedules skip it; paid up it writes again.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, pbkdf2Sync } from 'node:crypto';
const pinRec = (pin) => { const salt = '56'.repeat(16); return { hash: pbkdf2Sync(pin, Buffer.from(salt, 'hex'), 100000, 32, 'sha256').toString('hex'), salt, iterations: 100000, algo: 'pbkdf2-sha256', failedCount: 0, lockedUntil: '' }; };
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const S = REPO + '/pos/test';
const PID = 'factory-manager-ece82', FS = 'http://127.0.0.1:8085', AU = 'http://127.0.0.1:9099';
const FN = 'http://localhost:8788/.netlify/functions/';
const R = {}, fails = [];
const check = (n, c, x) => { if (!c) fails.push(n + (x !== undefined ? ' — ' + JSON.stringify(x).slice(0, 300) : '')); };
process.on('unhandledRejection', (e) => { console.log(JSON.stringify({ fails, ...R, crash: String(e && e.message || e) }, null, 1)); process.exit(1); });
const toFs = (v) => v === null ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : typeof v === 'string' ? { stringValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(toFs) } } : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFs(x)])) } };
const fromFs = (f) => 'stringValue' in f ? f.stringValue : 'integerValue' in f ? parseInt(f.integerValue, 10) : 'booleanValue' in f ? f.booleanValue : 'nullValue' in f ? null : 'arrayValue' in f ? (f.arrayValue.values || []).map(fromFs) : 'mapValue' in f ? Object.fromEntries(Object.entries(f.mapValue.fields || {}).map(([k, x]) => [k, fromFs(x)])) : 'doubleValue' in f ? f.doubleValue : null;
const docs = `${FS}/v1/projects/${PID}/databases/(default)/documents`;
const H = { Authorization: 'Bearer owner', 'content-type': 'application/json' };
const put = (p, data) => fetch(`${docs}/${p}`, { method: 'PATCH', headers: H, body: JSON.stringify({ fields: toFs(data).mapValue.fields }) });
const getDoc = async (p) => { const r = await (await fetch(`${docs}/${p}`, { headers: H })).json(); return r.fields ? Object.fromEntries(Object.entries(r.fields).map(([k, x]) => [k, fromFs(x)])) : null; };
const listColl = async (coll) => { const r = await (await fetch(`${docs}/pos/retail/${coll}?pageSize=300`, { headers: H })).json(); return (r.documents || []).map(d => ({ id: d.name.split('/').pop(), ...Object.fromEntries(Object.entries(d.fields || {}).map(([k, x]) => [k, fromFs(x)])) })); };
const srv = (e, s = '') => ({ entityId: e, storeId: s, createdBy: 'server', createdAt: '2026-10-21T08:00:00.000Z', deviceId: 'server' });
await fetch(`${FS}/emulator/v1/projects/${PID}/databases/(default)/documents`, { method: 'DELETE' });
await fetch(`${AU}/emulator/v1/projects/${PID}/accounts`, { method: 'DELETE' });
const mk = async (email) => (await (await fetch(`${AU}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'secret123', returnSecureToken: true }) })).json());
const own = await mk('owner@shop.co.za');
await put('pos/retail/users/' + own.localId, { email: 'owner@shop.co.za', name: 'Jean', role: 'owner', active: true, entityIds: [], storeIds: [], defaultStoreId: '', pinSet: false, ...srv('*') });
await put('pos/retail', { name: 'Bellville Furniture' });
const cas = await mk('cathy@shop.co.za');
await put('pos/retail/users/' + cas.localId, { email: 'cathy@shop.co.za', name: 'Cathy', role: 'manager', active: true, entityIds: ['BF'], storeIds: [], defaultStoreId: '', pinSet: false, ...srv('BF') });

let server = null;
if (!(await fetch('http://localhost:8788/pos/').then(r => r.ok).catch(() => false))) {
  server = spawn('node', [S + '/server.mjs', REPO], { stdio: 'inherit' });
  for (let i = 0; i < 30; i++) { await new Promise(r => setTimeout(r, 300)); if (await fetch('http://localhost:8788/pos/').then(r => r.ok).catch(() => false)) break; }
}
const call = async (fn, body, token) => { const r = await fetch(FN + fn, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json().catch(() => ({}))) }; };

const signIn = async (email) => (await (await fetch(`${AU}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'secret123', returnSecureToken: true }) })).json());

R.cas = await call('pos-auth', { action: 'testSpace', peek: true }, cas.idToken); check('a manager cannot make it', R.cas.status === 403, R.cas);
R.peek0 = await call('pos-auth', { action: 'testSpace', peek: true }, own.idToken); check('none yet', R.peek0.ok && R.peek0.testSpace === null, R.peek0);
R.self = await call('pos-auth', { action: 'testSpace', email: 'owner@shop.co.za' }, own.idToken); check('not the owner\'s own email', R.self.status === 400, R.self);
R.made = await call('pos-auth', { action: 'testSpace', email: 'owner+test@shop.co.za' }, own.idToken);
check('made, the email sent', R.made.ok && R.made.made && /emailed a link/.test(R.made.text), R.made);
const live = await getDoc('pos/retail'); const gid = live.testSpace && live.testSpace.groupId;
check('the live business remembers its test space', /^g[A-Za-z0-9]+$/.test(gid || '') && live.testSpace.email === 'owner+test@shop.co.za' && live.name === 'Bellville Furniture', live);
const g = await getDoc('posGroups/' + gid);
check('its own space: free, test, named TEST', g && g.status === 'free' && g.test === true && g.testOf === 'retail' && g.name === 'Bellville Furniture · TEST', g);
const tu = await getDoc('pos/' + gid + '/users/' + g.ownerUid); check('its login is its owner', tu && tu.role === 'owner' && tu.email === 'owner+test@shop.co.za', tu);
check('nothing written into the live staff list', !(await listColl('users')).some(u => u.email === 'owner+test@shop.co.za'));
// the test login signs in to the test space (its password set here as the emailed link would)
await fetch(`${AU}/identitytoolkit.googleapis.com/v1/projects/${PID}/accounts:update`, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer owner' }, body: JSON.stringify({ localId: g.ownerUid, password: 'secret123' }) });
const t = await signIn('owner+test@shop.co.za');
R.me = await call('pos-auth', { action: 'me' }, t.idToken); check('signing in lands in the test space as its owner', R.me.groupId === gid && R.me.user && R.me.user.role === 'owner', R.me);
R.st = await call('pos-billing', { action: 'status' }, t.idToken); check('marked test, never expires', R.st.ok && R.st.test === true && R.st.status === 'free' && R.st.access === 'ok', R.st);
R.stLive = await call('pos-billing', { action: 'status' }, own.idToken); check('the live one is not marked test', R.stLive.ok && !R.stLive.test, R.stLive);
R.inTest = await call('pos-auth', { action: 'testSpace', email: 'x+t@shop.co.za' }, t.idToken); check('no test space of a test space', R.inTest.status === 409, R.inTest);
R.peek = await call('pos-auth', { action: 'testSpace', peek: true }, own.idToken); check('peek: the test login', R.peek.ok && R.peek.testSpace.email === 'owner+test@shop.co.za', R.peek);
R.again = await call('pos-auth', { action: 'testSpace', email: 'owner+test@shop.co.za' }, own.idToken); check('the same email again: the email sent again, nothing new made', R.again.ok && R.again.again, R.again);
R.other = await call('pos-auth', { action: 'testSpace', email: 'owner+test2@shop.co.za' }, own.idToken); check('a second, different test login: refused', R.other.status === 409, R.other);
R.used = await (async () => { const u = await mk('someone@else.co.za'); await put('posMembers/' + u.localId, { groupId: 'gOther' }); await put('pos/retail', { name: 'Bellville Furniture', testSpace: null }); return call('pos-auth', { action: 'testSpace', email: 'someone@else.co.za' }, own.idToken); })();
check('an email already in a business: refused', R.used.status === 409 && /already signs in/.test(R.used.error || ''), R.used);

console.log(JSON.stringify({ fails, ok: fails.length === 0 }, null, 1));
if (server) server.kill();
process.exit(fails.length ? 1 : 0);
