// Retail POS: Admin → Settings → Pricing on the screen. The owner sets the company's target markup and a different one
// for a product category; it is saved on the company's settings, shown again after a reload, and a category's figure
// can be cleared again. (The assistant's discount check against it is in assist-api.test.mjs.)
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const S = REPO + '/pos/test';
const PID = 'factory-manager-ece82', FS = 'http://127.0.0.1:8085', AU = 'http://127.0.0.1:9099', BASE = 'http://localhost:8788/pos/?emulator=1';
const FBDIR = process.env.FIREBASE_SDK_DIR || '';
const R = {}, fails = [], errs = [];
const check = (n, c, x) => { if (!c) fails.push(n + (x !== undefined ? ' — ' + JSON.stringify(x).slice(0, 400) : '')); };
process.on('unhandledRejection', (e) => { console.log(JSON.stringify({ fails, errs, ...R, crash: String(e && e.stack || e).slice(0, 800) }, null, 1)); process.exit(1); });
const toFs = (v) => v === null ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? { integerValue: String(v) } : typeof v === 'string' ? { stringValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(toFs) } } : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFs(x)])) } };
const fromFs = (f) => 'stringValue' in f ? f.stringValue : 'integerValue' in f ? parseInt(f.integerValue, 10) : 'doubleValue' in f ? f.doubleValue : 'booleanValue' in f ? f.booleanValue : 'nullValue' in f ? null : 'arrayValue' in f ? (f.arrayValue.values || []).map(fromFs) : 'mapValue' in f ? Object.fromEntries(Object.entries(f.mapValue.fields || {}).map(([k, x]) => [k, fromFs(x)])) : null;
const docs = `${FS}/v1/projects/${PID}/databases/(default)/documents`;
const H = { Authorization: 'Bearer owner', 'content-type': 'application/json' };
const put = (p, data) => fetch(`${docs}/${p}`, { method: 'PATCH', headers: H, body: JSON.stringify({ fields: toFs(data).mapValue.fields }) });
const getDoc = async (p) => { const r = await (await fetch(`${docs}/${p}`, { headers: H })).json(); return r.fields ? Object.fromEntries(Object.entries(r.fields).map(([k, x]) => [k, fromFs(x)])) : null; };
const srv = (e, s = '') => ({ entityId: e, storeId: s, createdBy: 'server', createdAt: '2026-10-21T08:00:00.000Z', updatedBy: 'server', updatedAt: '2026-10-21T08:00:00.000Z', deviceId: 'server' });
await fetch(`${FS}/emulator/v1/projects/${PID}/databases/(default)/documents`, { method: 'DELETE' });
await fetch(`${AU}/emulator/v1/projects/${PID}/accounts`, { method: 'DELETE' });
const own = await (await fetch(`${AU}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'owner@shop.co.za', password: 'secret123', returnSecureToken: true }) })).json();
await put('pos/retail/users/' + own.localId, { email: 'owner@shop.co.za', name: 'Jean', role: 'owner', active: true, entityIds: [], storeIds: [], defaultStoreId: 'RC-1', pinSet: false, ...srv('*') });
await put('pos/retail/entities/RC', { legalName: 'ReptiCube', tradingName: 'ReptiCube', vatRegistered: false, invoicePrefix: 'RC', active: true, ...srv('RC') });
await put('pos/retail/settings/RC', { vat: { rates: [{ rateBp: 1500, effectiveFrom: '2018-04-01' }] }, ...srv('RC') });
await put('pos/retail/stores/RC-1', { entityId: 'RC', name: 'Repticube', active: true, paymentMethods: ['cash'], ...srv('RC', 'RC-1') });
let n = 0; for (const c of ['RCB Range', 'RCV Range', 'Thermometers', '']) await put('pos/retail/products/p' + (++n), { name: 'Item ' + n, sku: 'S' + n, barcodes: [], category: c, brand: '', type: 'stock', vatClass: 'standard', trackStock: true, costCents: 10000, priceCents: 25000, hasVariants: false, archived: false, ...srv('RC') });

let server = null;
if (!(await fetch(BASE).then(r => r.ok).catch(() => false))) {
  server = spawn('node', [S + '/server.mjs', REPO], { stdio: 'inherit' });
  for (let i = 0; i < 30; i++) { await new Promise(r => setTimeout(r, 300)); if (await fetch(BASE).then(r => r.ok).catch(() => false)) break; }
}
const b = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1280, height: 950 } });
await ctx.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
await ctx.route(/^https:\/\/(identitytoolkit|securetoken|firestore)\.googleapis\.com\//, r => { errs.push('LIVE REQUEST BLOCKED ' + r.request().url().slice(0, 80)); return r.abort(); });
if (FBDIR) await ctx.route(/www\.gstatic\.com\/firebasejs\/10\.13\.0\/(firebase-[\w-]+\.js)/, r => r.fulfill({ path: FBDIR + '/' + r.request().url().split('/').pop(), contentType: 'text/javascript' }));
const p = await ctx.newPage();
p.on('pageerror', e => errs.push('PAGEERROR ' + e.message)); p.on('dialog', d => d.accept());
const toastLike = async (re, ms = 12000) => { const t0 = Date.now(); let t = ''; while (Date.now() - t0 < ms) { t = (await p.locator('#toast').innerText().catch(() => '')).trim(); if (re.test(t)) return t; await p.waitForTimeout(200); } return t; };
const openSettings = async () => { await p.waitForSelector('#nav [data-view=admin]', { state: 'attached', timeout: 20000 }); await p.waitForTimeout(800); await p.evaluate(() => document.querySelector('#nav [data-view=admin]').click()); await p.waitForTimeout(300); await p.click('[data-sub=settings]'); await p.waitForSelector('#se-pr-target', { timeout: 15000 }); await p.waitForTimeout(600); };
await p.goto(BASE, { waitUntil: 'load' });
await p.waitForSelector('#login:not([hidden])');
const sw = p.locator('#login-switch [data-mode=email]'); if (await sw.isVisible()) await sw.click();
await p.fill('#login-email', 'owner@shop.co.za'); await p.fill('#login-pass', 'secret123'); await p.click('#login-submit');
await openSettings();
R.card = (await p.locator('#se-pricing').innerText()).replace(/\s+/g, ' ');
check('the Pricing card lists the company\'s categories, each with its own box', /target markup/i.test(R.card) && (await p.locator('[data-prcat]').count()) === 3 && (await p.locator('[data-prcat="RCB Range"]').count()) === 1 && (await p.inputValue('#se-pr-target')) === '', R.card.slice(0, 300));
await p.fill('#se-pr-target', '60'); await p.fill('[data-prcat="RCB Range"]', '82.5');
await p.click('[data-act=settings-save]'); R.t = await toastLike(/Settings saved/);
let s = (await getDoc('pos/retail/settings/RC')).pricing;
check('saved on the company\'s settings', /Settings saved/.test(R.t) && s && s.targetMarkupPct === 60 && s.byCategory['RCB Range'] === 82.5 && Object.keys(s.byCategory).length === 1, s);
await p.reload({ waitUntil: 'load' }); await openSettings();
check('shown again after a reload; an empty category shows the company\'s figure as its hint', (await p.inputValue('#se-pr-target')) === '60' && (await p.inputValue('[data-prcat="RCB Range"]')) === '82.5' && (await p.inputValue('[data-prcat="RCV Range"]')) === '' && (await p.getAttribute('[data-prcat="RCV Range"]', 'placeholder')) === '60');
if (process.env.SHOT_DIR) await p.locator('#se-pricing').screenshot({ path: process.env.SHOT_DIR + '/pricing-card.png' });
await p.fill('[data-prcat="RCB Range"]', ''); await p.fill('#se-pr-target', '');
await p.click('[data-act=settings-save]'); await toastLike(/Settings saved/); await p.waitForTimeout(500);
s = (await getDoc('pos/retail/settings/RC')).pricing;
check('cleared again: no target', s && s.targetMarkupPct === null && Object.keys(s.byCategory || {}).length === 0, s);
console.log(JSON.stringify({ fails, errs }, null, 1));
console.log(fails.length || errs.length ? (fails.length + errs.length) + ' FAILED' : 'pricing: all passed');
await b.close(); if (server) server.kill();
process.exit(fails.length || errs.length ? 1 : 0);
