// The owner's test business on screen: Admin → Companies → Test login, then signing in to it: TEST at the top, the demo offered.
// (server checks: testspace-api.test.mjs) The owner's test business: a login of its own, a space of its own, never expires, marked TEST.
// (was: Factory Manager POS: a business signs up and pays.) A new login starts a
// business (its own space, a 14-day trial, the person as owner); a login that
// already belongs to a business cannot start another; the subscription's
// standing (trial, days left, the price); checkout needs PayFast and the
// owner; once the trial runs out unpaid the business reads but cannot write,
// signing in still works and the schedules skip it; paid up it writes again.
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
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
await put('pos/retail/entities/BF', { legalName: 'Bellville Furniture (Pty) Ltd', tradingName: 'Bellville Furniture', vatRegistered: true, vatNo: '4123456789', invoicePrefix: 'BF', active: true, ...srv('BF') });
await put('pos/retail/stores/BF-BELL', { entityId: 'BF', name: 'Bellville', active: true, paymentMethods: ['cash', 'card'], ...srv('BF', 'BF-BELL') });
const cas = await mk('cathy@shop.co.za');
await put('pos/retail/users/' + cas.localId, { email: 'cathy@shop.co.za', name: 'Cathy', role: 'manager', active: true, entityIds: ['BF'], storeIds: [], defaultStoreId: '', pinSet: false, ...srv('BF') });

let server = null;
if (!(await fetch('http://localhost:8788/pos/').then(r => r.ok).catch(() => false))) {
  server = spawn('node', [S + '/server.mjs', REPO], { stdio: 'inherit' });
  for (let i = 0; i < 30; i++) { await new Promise(r => setTimeout(r, 300)); if (await fetch('http://localhost:8788/pos/').then(r => r.ok).catch(() => false)) break; }
}
const call = async (fn, body, token) => { const r = await fetch(FN + fn, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json().catch(() => ({}))) }; };

const SHOTS = process.env.SHOTS || '';
const FBDIR = process.env.FIREBASE_SDK_DIR || '', errs = [];
const b = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
await ctx.route(/^https:\/\/(identitytoolkit|securetoken|firestore|firebaseinstallations)\.googleapis\.com/, r => r.abort());   // never the live services
if (FBDIR) await ctx.route(/www\.gstatic\.com\/firebasejs\/10\.13\.0\/(firebase-[\w-]+\.js)/, r => r.fulfill({ path: FBDIR + '/' + r.request().url().split('/').pop(), contentType: 'text/javascript' }));
const p = await ctx.newPage();
p.on('pageerror', e => errs.push('PAGEERROR ' + e.message));
const toast = async () => { await p.waitForTimeout(900); return (await p.locator('#toast').innerText().catch(() => '')).trim(); };
const txt = (sel) => p.locator(sel).innerText().then(t => t.replace(/\s+/g, ' ').trim()).catch(() => '');
const sub = async (s) => { await p.evaluate(() => document.querySelector('#nav [data-view=admin]').click()); await p.waitForTimeout(400); await p.click('[data-sub=' + s + ']'); await p.waitForTimeout(700); };
const signIn = async (email, pass) => { await p.waitForSelector('#login:not([hidden])'); const sw = p.locator('#login-switch [data-mode=email]'); if (await sw.isVisible()) await sw.click(); await p.fill('#login-email', email); await p.fill('#login-pass', pass); await p.click('#login-submit'); };
await p.goto('http://localhost:8788/pos/?emulator=1', { waitUntil: 'load' });
await signIn('owner@shop.co.za', 'secret123'); await p.waitForSelector('#nav [data-view=admin]', { state: 'attached' }); await p.waitForTimeout(1500);
check('the live business has no TEST bar', !/TEST BUSINESS/.test(await txt('#billing-bar')) || await p.locator('#billing-bar').isHidden());
await sub('companies');
R.card = await txt('.test-card'); check('Companies: the Test login card', /Test login/i.test(R.card) && /without touching the live shop/.test(R.card), R.card);
await p.click('[data-act=test-space]'); await p.waitForSelector('#ts-email');
check('the email suggested: the owner\'s with +test', (await p.inputValue('#ts-email')) === 'owner+test@shop.co.za');
if (SHOTS) await p.screenshot({ path: SHOTS + '/t1-make.png' });
await p.click('#modal-ok'); R.made = await toast(); check('made, said so', /Test login made/.test(R.made), R.made);
const live = await getDoc('pos/retail'), g = await getDoc('posGroups/' + live.testSpace.groupId);
await fetch(`${AU}/identitytoolkit.googleapis.com/v1/projects/${PID}/accounts:update`, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer owner' }, body: JSON.stringify({ localId: g.ownerUid, password: 'secret123' }) });
await p.click('#sign-out'); await p.waitForTimeout(800);
await signIn('owner+test@shop.co.za', 'secret123'); await p.waitForTimeout(2500);
R.bar = await txt('#billing-bar'); check('signed in to the test business: TEST at the top', /TEST BUSINESS/.test(R.bar) && /nothing here touches the live shop/.test(R.bar), R.bar);
await sub('companies');
R.empty = await txt('#screen'); check('an empty business, the demo offered, no Test login card', /Build the demo business/i.test(R.empty) && !(await p.$('.test-card')), R.empty.slice(-400));
if (SHOTS) await p.screenshot({ path: SHOTS + '/t2-test-business.png' });
check('no page errors', errs.length === 0, errs);
await b.close();
console.log(JSON.stringify({ fails, ok: fails.length === 0 }, null, 1));
if (server) server.kill();
process.exit(fails.length ? 1 : 0);
