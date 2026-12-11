// The company's logo: uploaded under Admin → Companies (trimmed, made small, kept on the company) and printed on the slip.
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
const sub = async (s) => { await p.evaluate(() => document.querySelector('#nav [data-view=admin]').click()); await p.waitForTimeout(400); await p.click('[data-sub=' + s + ']'); await p.waitForTimeout(700); };
const signIn = async (email, pass) => { await p.waitForSelector('#login:not([hidden])'); const sw = p.locator('#login-switch [data-mode=email]'); if (await sw.isVisible()) await sw.click(); await p.fill('#login-email', email); await p.fill('#login-pass', pass); await p.click('#login-submit'); };
await p.goto('http://localhost:8788/pos/?emulator=1', { waitUntil: 'load' });
await signIn('owner@shop.co.za', 'secret123'); await p.waitForSelector('#nav [data-view=admin]', { state: 'attached' }); await p.waitForTimeout(1500);
await sub('companies');
await p.click('[data-act=entity-edit][data-id=BF]'); await p.waitForSelector('#en-logo-file', { state: 'attached' });
await p.setInputFiles('#en-logo-file', REPO + '/pos/brand/bellville-furniture-logo.png'); R.up = await toast();
check('the logo is read and shown before saving', /Logo ready/.test(R.up) && await p.isVisible('#en-logo-img') && (await p.inputValue('#en-logo')).startsWith('data:image/png;base64,'), R.up);
if (SHOTS) await p.screenshot({ path: SHOTS + '/logo-form.png' });
await p.click('[data-act=entity-save]'); await p.waitForTimeout(1500);
const ent = await getDoc('pos/retail/entities/BF');
check('kept on the company: a PNG, small', String(ent.logoUrl || '').startsWith('data:image/png;base64,') && ent.logoUrl.length < 700000, String(ent.logoUrl || '').slice(0, 40) + ' ' + String(ent.logoUrl || '').length);
// the slip prints it
R.slip = await p.evaluate(async (logo) => { const r = await import('/pos/js/receipt.js'); const m = r.receiptModel({ sale: { docNo: 'BF-000001', totalCents: 2500, vatCents: 326, subtotalCents: 2500, clientCreatedAt: new Date().toISOString(), series: 'INV' }, lines: [], payments: [], entity: { tradingName: 'Bellville Furniture', vatRegistered: true, vatNo: '4123456789', logoUrl: logo }, store: { name: 'Bellville' }, settings: {} }); return r.slipHtml(m); }, ent.logoUrl);
check('the slip shows the logo instead of the name', /class="slip-logo" src="data:image\/png/.test(R.slip), R.slip.slice(0, 300));
check('no page errors', errs.length === 0, errs);
await b.close();
console.log(JSON.stringify({ fails, ok: fails.length === 0 }, null, 1));
if (server) server.kill();
process.exit(fails.length ? 1 : 0);
