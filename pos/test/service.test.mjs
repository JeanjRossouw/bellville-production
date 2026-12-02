// Retail POS: Sales → Service on the screen. The delivery schedule by day (overdue, today, tomorrow) for everyone; a
// service note logged from a row of it, and from Log a note by searching for the order; a complaint open until it is
// resolved with what was done; the summary; and the Service note button on an order's own screen.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const S = REPO + '/pos/test';
const PID = 'factory-manager-ece82', FS = 'http://127.0.0.1:8085', AU = 'http://127.0.0.1:9099', BASE = 'http://localhost:8788/pos/?emulator=1';
const FBDIR = process.env.FIREBASE_SDK_DIR || '';
const R = {}, fails = [], errs = [];
const check = (n, c, x) => { if (!c) fails.push(n + (x !== undefined ? ' — ' + JSON.stringify(x).slice(0, 500) : '')); };
process.on('unhandledRejection', (e) => { console.log(JSON.stringify({ fails, errs, ...R, crash: String(e && e.stack || e).slice(0, 900) }, null, 1)); process.exit(1); });
const toFs = (v) => v === null ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? { integerValue: String(v) } : typeof v === 'string' ? { stringValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(toFs) } } : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFs(x)])) } };
const docs = `${FS}/v1/projects/${PID}/databases/(default)/documents`;
const H = { Authorization: 'Bearer owner', 'content-type': 'application/json' };
const put = (p, data) => fetch(`${docs}/${p}`, { method: 'PATCH', headers: H, body: JSON.stringify({ fields: toFs(data).mapValue.fields }) });
const srv = (e, s = '') => ({ entityId: e, storeId: s, createdBy: 'server', createdAt: '2026-10-21T08:00:00.000Z', deviceId: 'server' });
await fetch(`${FS}/emulator/v1/projects/${PID}/databases/(default)/documents`, { method: 'DELETE' });
await fetch(`${AU}/emulator/v1/projects/${PID}/accounts`, { method: 'DELETE' });
const mk = async (email) => (await (await fetch(`${AU}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'secret123', returnSecureToken: true }) })).json());
const mgr = await mk('mia@shop.co.za');
await put('pos/retail/users/' + mgr.localId, { email: 'mia@shop.co.za', name: 'Mia', role: 'manager', active: true, entityIds: ['RC'], storeIds: ['RC-1'], defaultStoreId: 'RC-1', pinSet: false, ...srv('RC') });
await put('pos/retail/entities/RC', { legalName: 'ReptiCube', tradingName: 'ReptiCube', vatRegistered: false, invoicePrefix: 'RC', specialOrderPrefix: 'RC-SO', active: true, ...srv('RC') });
await put('pos/retail/settings/RC', { vat: { rates: [{ rateBp: 1500, effectiveFrom: '2018-04-01' }] }, ...srv('RC') });
await put('pos/retail/stores/RC-1', { entityId: 'RC', name: 'Repticube', active: true, paymentMethods: ['cash', 'card'], ...srv('RC', 'RC-1') });
const sa = (n) => new Date(Date.now() + 2 * 3600000 + n * 86400000).toISOString().slice(0, 10);
const line = (name, qty = 1) => ({ lineNo: 1, productId: '', name, qty, unitPriceCents: 100000, netCents: 100000 * qty, lineTotalCents: 100000 * qty, spec: {} });
const so = (id, no, client, status, o = {}) => put('pos/retail/specialOrders/' + id, { series: 'SO', docNo: 'RC-SO-' + no, status, customerId: 'c' + no, customerSnapshot: { name: client, phone: '08255500' + no.slice(-2) }, lines: [line('Enclosure ' + no)], lineCount: 1, totalCents: 100000, paidCents: 100000, balanceCents: 0, depositCents: 50000, expectedAt: sa(3), openedAt: '2026-11-20T08:00:00.000Z', clientCreatedAt: '2026-11-20T08:00:00.000Z', statusHistory: [], history: [], payments: [], ...o, ...srv('RC', 'RC-1') });
await so('s1', '000101', 'Anna Today', 'ready', { delivery: { kind: 'deliver', date: sa(0), slot: '08:00–12:00', address: '12 Main Rd, Durbanville', phone: '0825550001', confirmed: true } });
await so('s2', '000102', 'Ben Tomorrow', 'ready', { delivery: { kind: 'collect', date: sa(1), slot: '12:00–17:00', confirmed: true } });
await so('s3', '000103', 'Cara Overdue', 'outForDelivery', { delivery: { kind: 'deliver', date: sa(-2), slot: '08:00–12:00', address: '5 Oak St, Brackenfell', confirmed: true, driverName: 'Themba' } });
await so('s4', '000104', 'Dan Unbooked', 'ready');
await so('s5', '000105', 'Eve Delivered', 'delivered', { completedAt: new Date(Date.now() - 86400000).toISOString(), delivery: { kind: 'deliver', date: sa(-1), slot: '08:00–12:00', address: '9 Hill Ave', confirmed: true } });
await so('s6', '000106', 'Fay In Production', 'inProduction');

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
const text = (sel) => p.locator(sel).innerText().then(t => t.replace(/\s+/g, ' ').trim()).catch(() => '');
await p.goto(BASE, { waitUntil: 'load' });
await p.waitForSelector('#login:not([hidden])');
const sw = p.locator('#login-switch [data-mode=email]'); if (await sw.isVisible()) await sw.click();
await p.fill('#login-email', 'mia@shop.co.za'); await p.fill('#login-pass', 'secret123'); await p.click('#login-submit');
await p.waitForSelector('#nav [data-view=service]', { state: 'attached', timeout: 20000 }); await p.waitForTimeout(800);
await p.evaluate(() => document.querySelector('#nav [data-view=service]').click()); await p.waitForTimeout(1800);

// ---- the delivery schedule
R.sched = await text('#screen');
check('Service opens on the delivery schedule: overdue, today, tomorrow, and delivered this week', /Delivery schedule/i.test(R.sched) && /Overdue: the day has passed 1/i.test(R.sched) && /Today · [^·]*? 1 /i.test(R.sched) && /Tomorrow · [^·]*? 1 /i.test(R.sched) && /Delivered or collected this week 1/i.test(R.sched), R.sched);
check('each row: the slot, the order, the client, where to, and its state', /08:00–12:00 delivery RC-SO-000101 1 × Enclosure 000101 Anna Today 0825550001 12 Main Rd, Durbanville confirmed/i.test(R.sched) && /collection RC-SO-000102/.test(R.sched) && /at the shop/.test(R.sched) && /out · Themba/i.test(R.sched), R.sched.slice(0, 900));
check('what is ready and not booked is counted; an order still being made is not on the schedule', /1 order is ready and not booked yet/.test(R.sched) && !/000106/.test(R.sched) && !/000104/.test(R.sched), R.sched.slice(0, 300));
if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + '/pos-service-schedule.png' });

// ---- a complaint from a row of the schedule
await p.locator('tr', { hasText: 'RC-SO-000103' }).locator('[data-act=sv-note]').click(); await p.waitForSelector('#modal #sv-text');
check('the form opens on that order, the client filled in', /RC-SO-000103 · Cara Overdue/.test(await text('#modal .sv-picked')) && (await p.inputValue('#sv-customer')) === 'Cara Overdue' && await p.locator('#sv-reason-row').isHidden(), await text('#modal .sv-picked'));
await p.selectOption('#sv-kind', 'complaint');
check('choosing Complaint asks what it is about', await p.locator('#sv-reason-row').isVisible());
await p.click('#modal-ok'); check('nothing written: not saved', /Write what was said/.test(await toastLike(/Write/)));
await p.selectOption('#sv-reason', 'Driver or delivery'); await p.selectOption('#sv-how', 'Call');
await p.fill('#sv-text', 'Driver did not arrive Monday. Client took the day off work.'); await p.click('#modal-ok');
R.t1 = await toastLike(/Complaint logged/); check('saved, and said so', /Complaint logged: it stays open/.test(R.t1), R.t1);
await p.waitForTimeout(600);
check('the schedule row carries the note; the heading counts it', /1 note · 1 open/i.test(await text('#screen')) && /1 open · every follow-up/.test(await text('.page-head')), await text('.page-head'));

// ---- a follow-up found by searching, with a day to phone again
await p.click('[data-act=sv-add]'); await p.waitForSelector('#modal #sv-order-q');
await p.fill('#sv-order-q', 'ben tom'); await p.waitForTimeout(300);
check('the search finds the order by the client’s name', /RC-SO-000102 · Ben Tomorrow/.test(await text('#sv-order-hits')), await text('#sv-order-hits'));
await p.click('#sv-order-hits .sv-hit'); await p.waitForTimeout(200);
await p.fill('#sv-text', 'Confirmed collection for tomorrow afternoon.'); await p.fill('#sv-next', sa(0)); await p.click('#modal-ok');
await toastLike(/Note saved/); await p.waitForTimeout(500);
await p.click('[data-act=sv-tab][data-id=open]'); await p.waitForTimeout(500);
R.open = await text('#screen');
check('Open: the follow-up that is due first, then the complaint with how long it has been open', /Open \(2\)/i.test(R.open) && /follow up now/i.test(R.open) && R.open.toLowerCase().lastIndexOf('follow up now') < R.open.toLowerCase().indexOf('driver or delivery') && /open 0 days/i.test(R.open) && /Mia · Call/.test(R.open) && /RC-SO-000103 · 1 × Enclosure 000103/.test(R.open), R.open.slice(0, 700));
if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + '/pos-service-open.png' });

// ---- resolved, with what was done
await p.locator('.sv-note', { hasText: 'Driver did not arrive' }).locator('[data-act=sv-resolve]').click(); await p.waitForSelector('#modal #sv-res');
await p.click('#modal-ok'); check('resolving needs what was done', /Write a few words on what was done/.test(await toastLike(/few words/)));
await p.fill('#sv-res', 'Redelivered Wednesday, R200 voucher given.'); await p.click('#modal-ok'); await toastLike(/Complaint resolved/); await p.waitForTimeout(500);
check('it leaves Open', /Open \(1\)/i.test(await text('#screen')) && !/Driver did not arrive/.test(await text('#screen')));
await p.click('[data-act=sv-tab][data-id=all]'); await p.waitForTimeout(400);
R.all = await text('#screen');
check('All notes: both, the resolved one with how it was sorted out', /All notes \(2\)/i.test(R.all) && /How it was sorted out: Redelivered Wednesday, R200 voucher given\./.test(R.all) && /resolved/i.test(R.all), R.all.slice(0, 600));
await p.fill('#sv-q', 'voucher'); await p.waitForTimeout(400);
check('the search narrows the notes, and typing keeps its place', /Driver did not arrive/.test(await text('#screen')) && !/Confirmed collection/.test(await text('#screen')) && (await p.evaluate(() => document.activeElement && document.activeElement.id)) === 'sv-q');
await p.fill('#sv-q', ''); await p.waitForTimeout(300);
await p.click('[data-act=sv-kind][data-id=followup]'); await p.waitForTimeout(300);
check('the type buttons filter', /Confirmed collection/.test(await text('#screen')) && !/Driver did not arrive/.test(await text('#screen')));
await p.click('[data-act=sv-tab][data-id=summary]'); await p.waitForTimeout(400);
R.sum = await text('#screen');
check('the summary counts the complaint by reason', /NOTES 2/i.test(R.sum) && /COMPLAINTS 1/i.test(R.sum) && /STILL OPEN NOW 0/i.test(R.sum) && /Complaints by reason Driver or delivery 1/.test(R.sum) && /Who logged them Mia 2/.test(R.sum), R.sum.slice(0, 600));
if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + '/pos-service-summary.png' });

// ---- after a reload the notes are still there (they are the server's), and the order's own screen has the button
await p.reload({ waitUntil: 'load' }); await p.waitForSelector('#nav [data-view=service]', { state: 'attached', timeout: 20000 }); await p.waitForTimeout(800);
await p.evaluate(() => document.querySelector('#nav [data-view=service]').click()); await p.waitForTimeout(1500);
await p.click('[data-act=sv-tab][data-id=all]'); await p.waitForTimeout(1500);
check('after a reload both notes are read back', /All notes \(2\)/i.test(await text('#screen')) && /Redelivered Wednesday/.test(await text('#screen')), (await text('#screen')).slice(0, 300));
await p.evaluate(() => document.querySelector('#nav [data-view=orders]').click()); await p.waitForTimeout(1200);
await p.locator('[data-act=so-open]', { hasText: 'RC-SO-000106' }).first().click().catch(async () => { await p.locator('tr', { hasText: 'RC-SO-000106' }).first().click(); });
await p.waitForSelector('#modal [data-act=sv-note]', { timeout: 8000 });
await p.click('#modal [data-act=sv-note]'); await p.waitForSelector('#modal #sv-text');
check('Service note on the order’s own screen opens the form on that order', /RC-SO-000106 · Fay In Production/.test(await text('#modal .sv-picked')), await text('#modal .sv-picked'));
await p.fill('#sv-text', 'Client asked when it will be ready: told her Friday.'); await p.selectOption('#sv-kind', 'query'); await p.click('#modal-ok');
check('…and saves', /Note saved/.test(await toastLike(/Note saved/)));
console.log(JSON.stringify({ fails, errs }, null, 1));
console.log(fails.length || errs.length ? (fails.length + errs.length) + ' FAILED' : 'service: all passed');
await b.close(); if (server) server.kill();
process.exit(fails.length || errs.length ? 1 : 0);
