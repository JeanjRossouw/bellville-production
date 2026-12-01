// Retail POS: the set-your-password email, sent again. Adding a person with an email mails them a link once; the staff
// list has "Send login email" to mail it again (a new person who lost it, a forgotten password), for those who may
// manage that person; and the sign-in page has "Forgot password?". The emails land in the auth emulator's outbox.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const S = REPO + '/pos/test';
const PID = 'factory-manager-ece82', FS = 'http://127.0.0.1:8085', AU = 'http://127.0.0.1:9099', BASE = 'http://localhost:8788/pos/?emulator=1';
const FN = 'http://localhost:8788/.netlify/functions/';
const FBDIR = process.env.FIREBASE_SDK_DIR || '';
const R = {}, fails = [], errs = [];
const check = (n, c, x) => { if (!c) fails.push(n + (x !== undefined ? ' — ' + JSON.stringify(x).slice(0, 400) : '')); };
process.on('unhandledRejection', (e) => { console.log(JSON.stringify({ fails, errs, ...R, crash: String(e && e.stack || e).slice(0, 800) }, null, 1)); process.exit(1); });
const toFs = (v) => v === null ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? { integerValue: String(v) } : typeof v === 'string' ? { stringValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(toFs) } } : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFs(x)])) } };
const docs = `${FS}/v1/projects/${PID}/databases/(default)/documents`;
const H = { Authorization: 'Bearer owner', 'content-type': 'application/json' };
const put = (p, data) => fetch(`${docs}/${p}`, { method: 'PATCH', headers: H, body: JSON.stringify({ fields: toFs(data).mapValue.fields }) });
const srv = (e, s = '') => ({ entityId: e, storeId: s, createdBy: 'server', createdAt: '2026-10-21T08:00:00.000Z', deviceId: 'server' });
await fetch(`${FS}/emulator/v1/projects/${PID}/databases/(default)/documents`, { method: 'DELETE' });
await fetch(`${AU}/emulator/v1/projects/${PID}/accounts`, { method: 'DELETE' });
const mk = async (email) => (await (await fetch(`${AU}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'secret123', returnSecureToken: true }) })).json());
// the emulator's outbox is kept between runs: count from where this run started
const outbox = async (email) => ((await (await fetch(`${AU}/emulator/v1/projects/${PID}/oobCodes`)).json()).oobCodes || []).filter(c => c.email === email && c.requestType === 'PASSWORD_RESET').length;
const base = {}; for (const e of ['amore@shop.co.za', 'mia@shop.co.za', 'nobody@shop.co.za']) base[e] = await outbox(e);
const mails = async (email) => ({ length: (await outbox(email)) - base[email] });
const own = await mk('owner@shop.co.za'), mgr = await mk('mia@shop.co.za');
await put('pos/retail/users/' + own.localId, { email: 'owner@shop.co.za', name: 'Jean', role: 'owner', active: true, entityIds: [], storeIds: [], defaultStoreId: '', pinSet: false, ...srv('*') });
await put('pos/retail/users/' + mgr.localId, { email: 'mia@shop.co.za', name: 'Mia', role: 'manager', active: true, entityIds: ['RC'], storeIds: ['RC-1'], defaultStoreId: 'RC-1', pinSet: false, ...srv('RC') });
await put('pos/retail/members/' + own.localId, { groupId: 'retail' }).catch(() => {});
await put('pos/retail/entities/RC', { legalName: 'ReptiCube', tradingName: 'ReptiCube', vatRegistered: false, invoicePrefix: 'RC', active: true, ...srv('RC') });
await put('pos/retail/settings/RC', { vat: { rates: [{ rateBp: 1500, effectiveFrom: '2018-04-01' }] }, ...srv('RC') });
await put('pos/retail/stores/RC-1', { entityId: 'RC', name: 'Repticube', active: true, paymentMethods: ['cash'], ...srv('RC', 'RC-1') });

let server = null;
if (!(await fetch(BASE).then(r => r.ok).catch(() => false))) {
  server = spawn('node', [S + '/server.mjs', REPO], { stdio: 'inherit' });
  for (let i = 0; i < 30; i++) { await new Promise(r => setTimeout(r, 300)); if (await fetch(BASE).then(r => r.ok).catch(() => false)) break; }
}
const call = async (fn, body, token) => { const r = await fetch(FN + fn, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(body) }); return { http: r.status, ...(await r.json()) }; };

// ---- the server
R.add = await call('pos-auth', { action: 'createUser', name: 'Amore', role: 'manager', email: 'amore@shop.co.za', entityIds: ['RC'], storeIds: ['RC-1'] }, own.idToken);
check('adding someone with an email mails them once', R.add.ok && R.add.mailed === true && (await mails('amore@shop.co.za')).length === 1, R.add);
R.again = await call('pos-auth', { action: 'sendLogin', uid: R.add.uid, continueUrl: BASE }, own.idToken);
check('Send login email mails the link again', R.again.ok && /Amore has been emailed a link to set a password \(amore@shop\.co\.za\)/.test(R.again.text) && (await mails('amore@shop.co.za')).length === 2, R.again);
R.peer = await call('pos-auth', { action: 'sendLogin', uid: R.add.uid }, mgr.idToken);
check('a manager cannot send it for another manager', R.peer.http === 403 && (await mails('amore@shop.co.za')).length === 2, R.peer);
R.self = await call('pos-auth', { action: 'sendLogin' }, mgr.idToken);
check('anyone may send it to themself', R.self.ok && (await mails('mia@shop.co.za')).length === 1, R.self);
R.pinOnly = await call('pos-auth', { action: 'createUser', name: 'Zola', role: 'cashier', entityIds: ['RC'], storeIds: ['RC-1'], pin: '555555' }, own.idToken);
R.noEmail = await call('pos-auth', { action: 'sendLogin', uid: R.pinOnly.uid }, own.idToken);
check('someone with a PIN only has no email to send to', R.noEmail.http === 400 && /PIN only/.test(R.noEmail.error), R.noEmail);
await fetch(`${docs}/pos/retail/users/${R.add.uid}?updateMask.fieldPaths=active`, { method: 'PATCH', headers: H, body: JSON.stringify({ fields: { active: { booleanValue: false } } }) });
R.off = await call('pos-auth', { action: 'sendLogin', uid: R.add.uid }, own.idToken);
check('a deactivated person is not mailed', R.off.http === 409 && /deactivated/.test(R.off.error) && (await mails('amore@shop.co.za')).length === 2, R.off);
await fetch(`${docs}/pos/retail/users/${R.add.uid}?updateMask.fieldPaths=active`, { method: 'PATCH', headers: H, body: JSON.stringify({ fields: { active: { booleanValue: true } } }) });

// ---- the screens
const b = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.route(/fonts\.googleapis|fonts\.gstatic/, r => r.abort());
// nothing in this test may reach the live sign-in service or database: only the emulators
await ctx.route(/^https:\/\/(identitytoolkit|securetoken|firestore)\.googleapis\.com\//, r => { errs.push('LIVE REQUEST BLOCKED ' + r.request().url().slice(0, 80)); return r.abort(); });
if (FBDIR) await ctx.route(/www\.gstatic\.com\/firebasejs\/10\.13\.0\/(firebase-[\w-]+\.js)/, r => r.fulfill({ path: FBDIR + '/' + r.request().url().split('/').pop(), contentType: 'text/javascript' }));
const p = await ctx.newPage();
p.on('pageerror', e => errs.push('PAGEERROR ' + e.message)); p.on('dialog', d => d.accept());
const toastLike = async (re, ms = 15000) => { const t0 = Date.now(); let t = ''; while (Date.now() - t0 < ms) { t = (await p.locator('#toast').innerText().catch(() => '')).trim(); if (re.test(t)) return t; await p.waitForTimeout(250); } return t; };
await p.goto(BASE, { waitUntil: 'load' });
await p.waitForSelector('#login:not([hidden])');
const sw = p.locator('#login-switch [data-mode=email]'); if (await sw.isVisible()) await sw.click();
// forgot password on the sign-in page
await p.click('#login-forgot'); await p.waitForTimeout(300);
check('Forgot password with no email typed asks for it', /Type your email address above first/.test(await p.locator('#login-msg').innerText()), await p.locator('#login-msg').innerText());
await p.fill('#login-email', 'mia@shop.co.za'); await p.click('#login-forgot'); await p.waitForTimeout(1500);
R.forgot = await p.locator('#login-msg').innerText();
check('Forgot password mails the link to the email typed', /If mia@shop\.co\.za has a login, a link to set a new password is on its way/.test(R.forgot) && (await mails('mia@shop.co.za')).length === 2, [R.forgot, (await mails('mia@shop.co.za')).length]);
await p.fill('#login-email', 'nobody@shop.co.za'); await p.click('#login-forgot'); await p.waitForTimeout(1500);
check('an email with no login gets the same words (nothing is given away)', /If nobody@shop\.co\.za has a login/.test(await p.locator('#login-msg').innerText()) && (await mails('nobody@shop.co.za')).length === 0);
// the staff list
await p.fill('#login-email', 'owner@shop.co.za'); await p.fill('#login-pass', 'secret123'); await p.click('#login-submit');
await p.waitForSelector('#nav [data-view=admin]', { state: 'attached', timeout: 20000 }).catch(async () => { console.log('LOGIN STUCK', await p.locator('#login-msg').innerText().catch(() => ''), '|', (await p.locator('body').innerText()).slice(0, 400), errs); process.exit(1); }); await p.waitForTimeout(800);
await p.evaluate(() => document.querySelector('#nav [data-view=admin]').click()); await p.waitForTimeout(300); await p.click('[data-sub=staff]'); await p.waitForTimeout(1000);
const rowOf = (name) => p.locator('tr', { has: p.locator('strong', { hasText: name }) });
check('the button is on the rows with an email, not on the PIN-only row', await rowOf('Amore').locator('[data-act=staff-login]').count() === 1 && await rowOf('Mia').locator('[data-act=staff-login]').count() === 1 && await rowOf('Zola').locator('[data-act=staff-login]').count() === 0 && await rowOf('Jean').locator('[data-act=staff-login]').count() === 1);
await rowOf('Amore').locator('[data-act=staff-login]').click();
R.toast = await toastLike(/emailed a link/);
check('pressing it mails Amore and says so', /Amore has been emailed a link to set a password \(amore@shop\.co\.za\)/.test(R.toast) && (await mails('amore@shop.co.za')).length === 3, [R.toast, (await mails('amore@shop.co.za')).length]);
if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + '/staff-login-email.png' });
console.log(JSON.stringify({ fails, errs, toast: R.toast, forgot: R.forgot }, null, 1));
console.log(fails.length || errs.length ? (fails.length + errs.length) + ' FAILED' : 'login-email: all passed');
await b.close(); if (server) server.kill();
process.exit(fails.length || errs.length ? 1 : 0);
