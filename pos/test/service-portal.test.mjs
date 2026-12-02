// The Production Manager's staff portal (index.html, Firebase replaced by the stand-in): the Service tab. Whoever
// speaks to a client writes it down against the order, with the date, the time and their own name; a complaint stays
// open until someone says how it was sorted out; a note can carry the day to follow up; the summary counts what goes
// wrong; a manufacturer's login sees none of it; and a screen that missed another device's note does not wipe it.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP, AUTH, STORE } from './pm-standin.mjs';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const R = {}, fails = [], errs = [];
const check = (n, c, x) => { if (!c) fails.push(n + (x !== undefined ? ' — ' + JSON.stringify(x).slice(0, 500) : '')); };
const crash = (e) => { console.log(JSON.stringify({ fails, errs, ...R, crash: String(e && e.stack || e).slice(0, 900) }, null, 1)); process.exit(1); };
process.on('uncaughtException', crash); process.on('unhandledRejection', crash);

let server = null;
if (!(await fetch('http://localhost:8788/index.html').then(r => r.ok).catch(() => false))) {
  server = spawn('node', [REPO + '/pos/test/server.mjs', REPO], { stdio: 'inherit' });
  for (let i = 0; i < 30; i++) { await new Promise(r => setTimeout(r, 300)); if (await fetch('http://localhost:8788/index.html').then(r => r.ok).catch(() => false)) break; }
}
const order = (id, invoice, builder, o = {}) => ({ id, invoice, customer: 'Client ' + invoice, phone: '082555' + invoice, product: '3 Seater ' + invoice, fabric: 'Moldova', qty: 1, orderDate: '2026-11-01', paidDate: '2026-11-01', dueDate: '2026-11-29', status: 'pending', builder, ...o });
const production = () => JSON.stringify({
  bellville: { orders: [order('O1', '3701', 'Couch Patato'), order('O2', '3702', 'Legacy Upholstery'), order('O3', '3703', 'Couch Patato', { builderDone: true, builderDoneAt: '2026-11-05' })], manufacturers: [{ id: 'MFG-1', name: 'Couch Patato', email: 'o@cp.test' }, { id: 'MFG-2', name: 'Legacy Upholstery', email: 'o@lu.test' }], products: {}, inventory: {}, staff: [] },
  pinkfoot: { orders: [order('P1', '9001', '', { product: 'Rocking chair' })], products: {}, inventory: {}, staff: [] }, repticube: { orders: [], products: {}, inventory: {}, staff: [] }
});
const seed = (current) => ({
  users: { 'admin@bv.test': { uid: 'admin', password: 'secret12' }, 'cp@cp.test': { uid: 'cp', password: 'secret12' }, 'sipho@bv.test': { uid: 'sipho', password: 'secret12' } },
  docs: { 'users/admin': { email: 'admin@bv.test', role: 'admin' }, 'users/cp': { email: 'cp@cp.test', role: 'manufacturer', builderId: 'MFG-1', builder: 'Couch Patato' }, 'users/sipho': { email: 'sipho@bv.test', role: 'sales' }, 'shared-data/production': { data: production() } },
  current, listeners: [], subs: {}, writes: []
});
const b = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), args: ['--no-sandbox'] });
async function open(url, state) {
  const ctx = await b.newContext({ viewport: { width: 1200, height: 900 } });
  await ctx.route(/gstatic\.com\/firebasejs\/.*firebase-app\.js/, r => r.fulfill({ body: APP, contentType: 'text/javascript' }));
  await ctx.route(/gstatic\.com\/firebasejs\/.*firebase-auth\.js/, r => r.fulfill({ body: AUTH, contentType: 'text/javascript' }));
  await ctx.route(/gstatic\.com\/firebasejs\/.*firebase-firestore\.js/, r => r.fulfill({ body: STORE, contentType: 'text/javascript' }));
  await ctx.route(/^https:\/\/(?!www\.gstatic\.com\/firebasejs)/, r => r.abort());
  await ctx.addInitScript((s) => { window.__fb = s; try { localStorage.clear(); } catch (e) {} }, state);
  const p = await ctx.newPage();
  p.on('pageerror', e => errs.push('PAGEERROR ' + e.message));
  const answers = [];
  p.on('dialog', d => { const a = answers.shift(); if (a === false) d.dismiss(); else d.accept(a == null ? undefined : String(a)); });
  await p.goto('http://localhost:8788' + url, { waitUntil: 'load' });
  await p.waitForTimeout(2500);
  return { p, ctx, answers };
}
const shown = (p, id) => p.evaluate((id) => { const el = document.getElementById(id); return !!el && getComputedStyle(el).display !== 'none'; }, id);
const text = (p, sel) => p.locator(sel).innerText().then(t => t.replace(/\s+/g, ' ').trim()).catch(() => '');
const saved = (p) => p.evaluate(() => JSON.parse((window.__fb.docs['shared-data/production'] || {}).data || '{}'));

// ---- 1. a staff login logs a complaint from the order's card
{
  const { p, ctx, answers } = await open('/index.html', seed({ uid: 'sipho', email: 'sipho@bv.test' }));
  await p.evaluate(() => window.enterStaffPortalMode()); await p.waitForTimeout(700);
  check('the staff portal has a Service button', await shown(p, 'portal-service-btn') && /Service/.test(await text(p, '#portal-service-btn')), await text(p, '#portal-service-btn'));
  await p.click('button[onclick="openServiceNote(\'O1\')"]'); await p.waitForTimeout(300);
  R.modal = await text(p, '#service-modal');
  check('the form opens on that order, with the client filled in', /#3701 — 3 Seater 3701/.test(R.modal) && (await p.inputValue('#svc-customer')) === 'Client 3701' && (await p.inputValue('#svc-phone')) === '0825553701' && !!(await p.inputValue('#svc-when')), R.modal.slice(0, 300));
  check('the complaint reason shows only for a complaint', !(await shown(p, 'svc-reason-row')));
  await p.click('#svc-kinds button:has-text("Complaint")'); await p.waitForTimeout(150);
  check('…and shows once Complaint is chosen', await shown(p, 'svc-reason-row'));
  await p.click('button[onclick="saveServiceNote()"]'); await p.waitForTimeout(200);
  check('a note with nothing written is not saved', /Write what was said/.test(await text(p, '#svc-status')) && !((await saved(p)).bellville.service || []).length);
  await p.selectOption('#svc-reason', 'Late delivery'); await p.selectOption('#svc-how', 'WhatsApp');
  await p.fill('#svc-text', 'Client upset: promised for the 20th, still not delivered. I said I would phone the factory.');
  await p.click('button[onclick="saveServiceNote()"]'); await p.waitForTimeout(1500);
  let d = await saved(p); const n1 = (d.bellville.service || [])[0];
  check('saved with the order, the supplier, the kind, the reason, who wrote it and when; and it is open', n1 && n1.kind === 'complaint' && n1.reason === 'Late delivery' && n1.how === 'WhatsApp' && n1.orderId === 'O1' && n1.invoice === '3701' && n1.supplier === 'Couch Patato' && n1.customer === 'Client 3701' && n1.by === 'Sipho' && n1.status === 'open' && /^\d{4}-\d\d-\d\dT/.test(n1.at) && /^\d{4}-\d\d-\d\dT/.test(n1.loggedAt) && /phone the factory/.test(n1.text), n1);
  check('the Service button counts it, and the order card carries it', /Service \(1\)/.test(await text(p, '#portal-service-btn')) && /1 service note · 1 open/.test(await text(p, '#builder-portal-content')), await text(p, '#portal-service-btn'));

  // ---- 2. a follow-up on another order, found by searching, with a day to phone again
  await p.evaluate(() => window.setPortalView('service')); await p.waitForTimeout(400);
  R.openTab = await text(p, '#builder-portal-content');
  check('the Service tab opens on what is open: the complaint, how long it has been open', /Open \(1\)/.test(R.openTab) && /Complaint/.test(R.openTab) && /Late delivery/.test(R.openTab) && /#3701 — 3 Seater 3701/.test(R.openTab) && /Open 0 days/.test(R.openTab) && /Sipho/.test(R.openTab) && /Couch Patato/.test(R.openTab), R.openTab.slice(0, 500));
  await p.click('button[onclick="openServiceNote()"]'); await p.waitForTimeout(300);
  await p.click('button[onclick="saveServiceNote()"]'); await p.waitForTimeout(200);
  await p.fill('#svc-text', 'x'); await p.click('button[onclick="saveServiceNote()"]'); await p.waitForTimeout(200);
  check('without an order, the client’s name is asked for', /Pick the order, or type the client/.test(await text(p, '#svc-status')));
  await p.fill('#svc-order-q', '9001'); await p.waitForTimeout(300);
  check('the search finds orders of every business', /#9001 — Rocking chair/.test(await text(p, '#svc-order-hits')) && /PinkFoot/.test(await text(p, '#svc-order-hits')), await text(p, '#svc-order-hits'));
  await p.click('#svc-order-hits button'); await p.waitForTimeout(200);
  const today = await p.evaluate(() => new Date().toISOString().split('T')[0]);
  await p.fill('#svc-text', 'Phoned to confirm the delivery day. No answer, try again.'); await p.fill('#svc-next', today);
  await p.click('button[onclick="saveServiceNote()"]'); await p.waitForTimeout(1500);
  d = await saved(p); const n2 = (d.pinkfoot.service || [])[0];
  check('a follow-up with a day to phone again is filed under the order’s business and stays open', n2 && n2.kind === 'followup' && n2.orderId === 'P1' && n2.status === 'open' && n2.followUpOn === today && n2.reason === '' && n2.supplier === '', n2);
  R.openTab2 = await text(p, '#builder-portal-content');
  check('it is at the top of Open, marked to follow up now', /Open \(2\)/.test(R.openTab2) && R.openTab2.indexOf('Follow up now') > -1 && R.openTab2.indexOf('Follow up now') < R.openTab2.indexOf('Late delivery') && /2 open · 1 to follow up now · 2 notes on record/.test(await text(p, '#builder-portal-count')), [R.openTab2.slice(0, 300), await text(p, '#builder-portal-count')]);

  // ---- 3. resolved, with what was done
  answers.push(false);
  await p.click(`button[onclick="serviceResolve('${n1.id}')"]`); await p.waitForTimeout(400);
  check('cancelling leaves it open', (await saved(p)).bellville.service[0].status === 'open');
  answers.push('Factory delivers Friday; gave free delivery. Client happy.');
  await p.click(`button[onclick="serviceResolve('${n1.id}')"]`); await p.waitForTimeout(1500);
  d = await saved(p);
  check('resolved: how, by whom and when are kept', d.bellville.service[0].status === 'done' && /free delivery/.test(d.bellville.service[0].resolution) && d.bellville.service[0].resolvedBy === 'Sipho' && !!d.bellville.service[0].resolvedAt, d.bellville.service[0]);
  await p.evaluate(() => window.setServiceTab('all')); await p.waitForTimeout(300);
  R.all = await text(p, '#builder-portal-content');
  check('All notes shows both, the resolved one with how it was sorted out', /All notes \(2\)/.test(R.all) && /How it was sorted out: Factory delivers Friday/.test(R.all) && /Resolved/.test(R.all) && /No answer, try again/.test(R.all), R.all.slice(0, 500));
  await p.fill('#portal-search', '9001'); await p.waitForTimeout(400);
  check('the search box narrows the notes', /Rocking chair/.test(await text(p, '#builder-portal-content')) && !/3 Seater 3701/.test(await text(p, '#builder-portal-content')));
  await p.fill('#portal-search', ''); await p.waitForTimeout(300);
  await p.evaluate(() => window.setServiceTab('summary')); await p.waitForTimeout(300);
  R.sum = await text(p, '#builder-portal-content');
  check('the summary counts the complaint by reason and by supplier, and nothing is open', /NOTES 2/i.test(R.sum) && /COMPLAINTS 1/i.test(R.sum) && /STILL OPEN NOW 0/i.test(R.sum) && /Complaints by reason Late delivery 1/.test(R.sum) && /Complaints by supplier Couch Patato 1/.test(R.sum) && /Who logged them Sipho 2/.test(R.sum), R.sum.slice(0, 600));
  if (process.env.SHOT_DIR) { await p.screenshot({ path: process.env.SHOT_DIR + '/service-summary.png', fullPage: false }); await p.evaluate(() => window.setServiceTab('all')); await p.waitForTimeout(300); await p.screenshot({ path: process.env.SHOT_DIR + '/service-all.png' }); }
  check('a staff login has no delete on a note; the record stays', (await p.locator('button[onclick^="serviceDelete"]').count()) === 0);

  // ---- 4. another device logged a note this screen never saw: saving here does not wipe it
  await p.evaluate(() => { const doc = window.__fb.docs['shared-data/production']; const x = JSON.parse(doc.data); x.bellville.service.push({ id: 'SVC-OTHER', at: new Date().toISOString(), by: 'Lehandra', kind: 'compliment', text: 'Client loves the couch', orderId: 'O2', invoice: '3702', customer: 'Client 3702', status: '' }); doc.data = JSON.stringify(x); });
  answers.push(true);
  await p.evaluate(() => window.setServiceTab('open')); await p.waitForTimeout(200);
  answers.push('Reached the client: Tuesday is fine.');
  await p.click(`button[onclick="serviceResolve('${n2.id}')"]`); await p.waitForTimeout(1800);
  d = await saved(p);
  check('both are there: the other device’s note and this screen’s change', d.bellville.service.some(n => n.id === 'SVC-OTHER') && d.pinkfoot.service[0].status === 'done' && d.bellville.service.length === 2, d.bellville.service.map(n => n.id));
  await ctx.close();
}
// ---- 5. an admin may delete a mistake; a manufacturer sees no service notes at all
{
  const { p, ctx, answers } = await open('/index.html', seed({ uid: 'admin', email: 'admin@bv.test' }));
  await p.evaluate(() => window.enterStaffPortalMode()); await p.waitForTimeout(600);
  await p.evaluate(() => window.openServiceNote('O2', 'compliment')); await p.waitForTimeout(300);
  await p.fill('#svc-text', 'Typed on the wrong order'); await p.click('button[onclick="saveServiceNote()"]'); await p.waitForTimeout(1500);
  const id = (await saved(p)).bellville.service[0].id;
  check('a compliment is not left open', (await saved(p)).bellville.service[0].status === '' && !/Service \(/.test(await text(p, '#portal-service-btn')));
  await p.evaluate(() => { window.setServiceTab('all'); window.setPortalView('service'); }); await p.waitForTimeout(300);
  answers.push(true);
  await p.click(`button[onclick="serviceDelete('${id}')"]`); await p.waitForTimeout(1500);
  check('an admin deletes a mistake', ((await saved(p)).bellville.service || []).length === 0);
  await ctx.close();
}
{
  const { p, ctx } = await open('/index.html', seed({ uid: 'cp', email: 'cp@cp.test' }));
  check('a manufacturer’s portal has no Service button', !(await shown(p, 'portal-service-btn')) && !/Service note/.test(await text(p, '#builder-portal-content')));
  await p.evaluate(() => window.openServiceNote('O1')); await p.waitForTimeout(300);
  check('…and the form does not open for it', !(await shown(p, 'service-modal')));
  await ctx.close();
}
console.log(JSON.stringify({ fails, errs }, null, 1));
console.log(fails.length || errs.length ? (fails.length + errs.length) + ' FAILED' : 'service-portal: all passed');
await b.close(); if (server) server.kill();
process.exit(fails.length || errs.length ? 1 : 0);
