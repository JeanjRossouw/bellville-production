// The Production Manager (index.html, Firebase replaced by the stand-in) with the orders the portal feed places for
// ReptiCube's factory: the factory's own login opens only the "ReptiCube Factory" portal and sees only those orders
// (no Bellville order, no customer); it marks one done; the staff portal has a "ReptiCube Factory" tab that shows
// only them. The orders are made by the feed's own code (lib/portal-feed.mjs), from what the till sends.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP, AUTH, STORE } from './pm-standin.mjs';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const R = {}, fails = [], errs = [];
const check = (n, c, x) => { if (!c) fails.push(n + (x !== undefined ? ' — ' + JSON.stringify(x).slice(0, 500) : '')); };
const crash = (e) => { console.log(JSON.stringify({ fails, errs, ...R, crash: String(e && e.stack || e).slice(0, 800) }, null, 1)); process.exit(1); };
process.on('uncaughtException', crash); process.on('unhandledRejection', crash);

let server = null;
if (!(await fetch('http://localhost:8788/index.html').then(r => r.ok).catch(() => false))) {
  server = spawn('node', [REPO + '/pos/test/server.mjs', REPO], { stdio: 'inherit' });
  for (let i = 0; i < 30; i++) { await new Promise(r => setTimeout(r, 300)); if (await fetch('http://localhost:8788/index.html').then(r => r.ok).catch(() => false)) break; }
}

// the Production Manager as it stands, then the feed's work on it: two enclosure lines of one till order
const { applyPortal } = await import(REPO + '/netlify/functions/lib/portal-feed.mjs');
const { PORTALS } = await import(REPO + '/netlify/functions/lib/portal-link.mjs');
const data = {
  bellville: { orders: [{ id: 'O1', invoice: '3701', customer: 'Client 3701', product: '3 Seater 3701', fabric: 'Moldova', qty: 1, orderDate: '2026-11-01', paidDate: '2026-11-01', dueDate: '2026-11-29', status: 'pending', builder: 'Couch Patato' }], manufacturers: [{ id: 'MFG-1', name: 'Couch Patato', email: 'orders@cp.test' }], products: {}, inventory: {}, staff: [] },
  pinkfoot: { orders: [], products: {}, inventory: {}, staff: [] },
  repticube: { orders: [{ id: 'RC-OLD', invoice: '77', customer: 'Walk-in', product: 'In-house job', qty: 1, orderDate: '2026-11-20', dueDate: '2026-11-27', status: 'pending' }], products: {}, inventory: {}, staff: [] }
};
const fm = (id, n, product, qty, orderNo) => ({ id: `pos-${id}-${n}`, source: 'pos', status: 'new', externalRef: 'REPTICUBE-SO-000085', orderNo, product, qty, customerName: 'ReptiCube · Repticube', paidDate: '2026-12-01', dueDate: '2026-12-20', fabric: '', notes: `Custom order REPTICUBE-SO-000085 from the Repticube store (ReptiCube), signed off by the customer at the till.\nLine ${n} of 4 on REPTICUBE-SO-000085.\nDeliver to the store; the store hands it to the customer.`, events: [] });
const ap = applyPortal(data, PORTALS['pm-repticube'], [fm('shp-2990', 1, 'RCB120 PVC Reptile Enclosure – 1200 x 500 x 480 mm · Black', 1, 'RC-1001'), fm('shp-2990', 3, 'RCV120 Reptile PVC enclosure', 2, 'RC-1002')], '2026-12-01T08:10:00.000Z');
check('the feed placed two orders and added the supplier', ap.counts.placed === 2 && data.repticube.manufacturers[0].name === 'ReptiCube Factory' && data.repticube.orders.length === 3, ap.counts);
const production = JSON.stringify(data);
const seed = (current) => ({
  users: { 'admin@bv.test': { uid: 'admin', password: 'secret12' }, 'factory@rc.test': { uid: 'rcf', password: 'secret12' } },
  docs: { 'users/admin': { email: 'admin@bv.test', role: 'admin' }, 'users/rcf': { email: 'factory@rc.test', role: 'manufacturer', builderId: 'MFG-POS-repticube', builder: 'ReptiCube Factory' }, 'shared-data/production': { data: production } },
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
  p.on('dialog', d => d.accept());
  await p.goto('http://localhost:8788' + url, { waitUntil: 'load' });
  await p.waitForTimeout(2500);
  return { p, ctx };
}
const shown = (p, id) => p.evaluate((id) => { const el = document.getElementById(id); return !!el && getComputedStyle(el).display !== 'none'; }, id);
const text = (p, sel) => p.locator(sel).innerText().then(t => t.replace(/\s+/g, ' ').trim()).catch(() => '');
const saved = (p) => p.evaluate(() => JSON.parse((window.__fb.docs['shared-data/production'] || {}).data || '{}'));

// ---- 1. the factory's login: only the ReptiCube Factory portal, only its orders
{
  const { p, ctx } = await open('/index.html', seed({ uid: 'rcf', email: 'factory@rc.test' }));
  R.f1 = await text(p, '#builder-portal-content');
  check('the factory login opens the portal, not the full system', !(await shown(p, 'main-app')) && await shown(p, 'builder-only-view') && /repticube factory/i.test(await text(p, '#builder-portal-name')) && /manufacturer portal/i.test(await text(p, '#builder-portal-subtitle')), await text(p, '#builder-portal-name'));
  check('it shows the two enclosure orders: the till\'s number, the item, how many, the factory number', /#REPTICUBE-SO-000085 — RCB120 PVC Reptile Enclosure – 1200 x 500 x 480 mm · Black/.test(R.f1) && /#REPTICUBE-SO-000085 — RCV120 Reptile PVC enclosure/.test(R.f1) && /Qty 2/.test(R.f1) && /Factory no\. RC-1001/.test(R.f1) && /Line 3 of 4/.test(R.f1) && /2 open orders/.test(await text(p, '#builder-portal-count')), [R.f1.slice(0, 500), await text(p, '#builder-portal-count')]);
  check('no fabric tick on an enclosure (a till order with no fabric)', !/No fabric on this order|fabric arrives/.test(R.f1), R.f1.slice(0, 300));
  check('nothing of Bellville\'s, no in-house ReptiCube job, no customer of the shop', !/3701|In-house job|Client 3701|Walk-in/.test(R.f1), R.f1.slice(0, 300));
  if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + '/repticube-portal.png' });
  await p.click('button[onclick="builderPortalMarkDone(\'pos-shp-2990-1\')"]'); await p.waitForTimeout(1800);
  const o = (await saved(p)).repticube.orders.find(x => x.id === 'pos-shp-2990-1');
  check('Mark done is saved on the order (the feed carries it to the till as ready)', o && o.builderDone === true && !!o.builderDoneAt, o);
  check('the other order is untouched, and the ledger is kept through a save', (await saved(p)).repticube.orders.find(x => x.id === 'pos-shp-2990-3').builderDone !== true && !!(await saved(p)).posPortalImported['pos-shp-2990-1']);
  await ctx.close();
}
// ---- 2. the staff portal: a ReptiCube Factory tab with only those orders
{
  const { p, ctx } = await open('/index.html', seed({ uid: 'admin', email: 'admin@bv.test' }));
  await p.evaluate(() => window.enterStaffPortalMode()); await p.waitForTimeout(700);
  R.tabs = await text(p, '#portal-supplier-tabs');
  check('the staff portal has a ReptiCube Factory tab beside Couch Patato', /ReptiCube Factory 2/.test(R.tabs) && /Couch Patato 1/.test(R.tabs), R.tabs);
  await p.evaluate(() => window.setPortalSupplier('ReptiCube Factory')); await p.waitForTimeout(500);
  R.s2 = await text(p, '#builder-portal-content');
  check('on that tab: only the ReptiCube enclosure orders, tagged ReptiCube', /RCB120 PVC Reptile Enclosure/.test(R.s2) && /RCV120 Reptile PVC enclosure/.test(R.s2) && !/3701|In-house job/.test(R.s2) && /ReptiCube/.test(R.s2) && /2 orders with ReptiCube Factory/.test(await text(p, '#builder-portal-count')), [R.s2.slice(0, 300), await text(p, '#builder-portal-count')]);
  if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + '/repticube-staff-portal.png' });
  await ctx.close();
}
console.log(JSON.stringify({ fails, errs, f1: R.f1 && R.f1.slice(0, 400), tabs: R.tabs }, null, 1));
console.log(fails.length || errs.length ? (fails.length + errs.length) + ' FAILED' : 'repticube-portal: all passed');
await b.close(); if (server) server.kill();
process.exit(fails.length || errs.length ? 1 : 0);
