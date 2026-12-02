// Retail POS: gross profit for the month so far, per company and together (pos-report "profit", for the owner's All
// businesses screen). Till sales at the cost on the day, refunds taken off with their cost put back, online (Shopify)
// orders counted at the products' cost now, delivery fees and cancelled orders left out, last month left out, and
// the lines with no cost counted so the owner knows the figure is too high.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const S = REPO + '/pos/test';
const PID = 'factory-manager-ece82', FS = 'http://127.0.0.1:8085', AU = 'http://127.0.0.1:9099';
const FN = 'http://localhost:8788/.netlify/functions/';
const R = {}, fails = [];
const check = (n, c, x) => { if (!c) fails.push(n + (x !== undefined ? ' — ' + JSON.stringify(x).slice(0, 500) : '')); };
process.on('unhandledRejection', (e) => { console.log(JSON.stringify({ fails, ...R, crash: String(e && e.stack || e) }, null, 1)); process.exit(1); });
const toFs = (v) => v === null ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : typeof v === 'string' ? { stringValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(toFs) } } : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFs(x)])) } };
const docs = `${FS}/v1/projects/${PID}/databases/(default)/documents`;
const H = { Authorization: 'Bearer owner', 'content-type': 'application/json' };
const put = (p, data) => fetch(`${docs}/${p}`, { method: 'PATCH', headers: H, body: JSON.stringify({ fields: toFs(data).mapValue.fields }) });
const srv = (e, s = '', at = new Date().toISOString()) => ({ entityId: e, storeId: s, createdBy: 'server', createdAt: at, deviceId: 'server' });
await fetch(`${FS}/emulator/v1/projects/${PID}/databases/(default)/documents`, { method: 'DELETE' });
await fetch(`${AU}/emulator/v1/projects/${PID}/accounts`, { method: 'DELETE' });
const mk = async (email) => (await (await fetch(`${AU}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'secret123', returnSecureToken: true }) })).json());
const own = await mk('owner@shop.co.za'), mgr = await mk('mia@shop.co.za');
await put('pos/retail/users/' + own.localId, { email: 'owner@shop.co.za', name: 'Jean', role: 'owner', active: true, entityIds: [], storeIds: [], defaultStoreId: '', pinSet: false, ...srv('*') });
await put('pos/retail/users/' + mgr.localId, { email: 'mia@shop.co.za', name: 'Mia', role: 'manager', active: true, entityIds: ['BF'], storeIds: ['BF-1'], defaultStoreId: 'BF-1', pinSet: false, ...srv('BF') });
await put('pos/retail/entities/BF', { legalName: 'Bellville Furniture', tradingName: 'Bellville Furniture', vatRegistered: true, active: true, ...srv('BF') });
await put('pos/retail/entities/RC', { legalName: 'ReptiCube', tradingName: 'ReptiCube', vatRegistered: false, active: true, ...srv('RC') });
await put('pos/retail/settings/BF', { vat: { rates: [{ rateBp: 1500, effectiveFrom: '2018-04-01' }] }, ...srv('BF') });
await put('pos/retail/settings/RC', { vat: { rates: [{ rateBp: 1500, effectiveFrom: '2018-04-01' }] }, ...srv('RC') });
await put('pos/retail/stores/BF-1', { entityId: 'BF', name: 'Bellville', active: true, ...srv('BF', 'BF-1') });
await put('pos/retail/stores/RC-1', { entityId: 'RC', name: 'Repticube', active: true, ...srv('RC', 'RC-1') });
await put('pos/retail/products/pA', { name: 'Side table', costCents: 5000, priceCents: 23000, vatClass: 'standard', hasVariants: false, archived: false, ...srv('BF') });
await put('pos/retail/products/pRC', { name: 'RCB120 Enclosure', costCents: 200000, priceCents: 389900, vatClass: 'standard', hasVariants: false, archived: false, ...srv('RC') });
const now = new Date().toISOString(), old = new Date(Date.now() - 45 * 86400000).toISOString();
// Bellville: one sale this month (a couch with its cost, a cushion with none), a refund of a side table; and a sale 45 days ago
await put('pos/retail/sales/s1', { docNo: 'BF-1', totalCents: 138000, vatCents: 18000, vatRateBp: 1500, clientCreatedAt: now, ...srv('BF', 'BF-1') });
await put('pos/retail/saleLines/s1_1', { saleId: 's1', productId: 'pCouch', name: 'Couch', qty: 1, netCents: 115000, vatCents: 15000, costCents: 40000, ...srv('BF', 'BF-1', now) });
await put('pos/retail/saleLines/s1_2', { saleId: 's1', productId: 'pCush', name: 'Cushion', qty: 1, netCents: 23000, vatCents: 3000, costCents: 0, ...srv('BF', 'BF-1', now) });
await put('pos/retail/creditNotes/cn1', { docNo: 'BF-CN-1', totalCents: 23000, vatCents: 3000, vatRateBp: 1500, clientCreatedAt: now, lines: [{ productId: 'pA', qty: 1, lineTotalCents: 23000 }], ...srv('BF', 'BF-1') });
await put('pos/retail/sales/s0', { docNo: 'BF-0', totalCents: 999900, vatCents: 0, vatRateBp: 1500, clientCreatedAt: old, ...srv('BF', 'BF-1', old) });
await put('pos/retail/saleLines/s0_1', { saleId: 's0', productId: 'pCouch', name: 'Old couch', qty: 1, netCents: 999900, vatCents: 0, costCents: 1, ...srv('BF', 'BF-1', old) });
// ReptiCube: an online order this month (an enclosure and the delivery), a cancelled one, and one from 45 days ago
const line = (productId, name, qty, cents, o = {}) => ({ productId, name, qty, netCents: cents * qty, lineTotalCents: cents * qty, ...o });
await put('pos/retail/specialOrders/shp-1', { docNo: 'RC-SO-1', source: 'shopify', status: 'depositPaid', openedAt: now, totalCents: 402400, lines: [line('pRC', 'RCB120 Enclosure', 1, 389900), line('', 'Delivery · Standard', 1, 12500)], ...srv('RC', 'RC-1') });
await put('pos/retail/specialOrders/shp-2', { docNo: 'RC-SO-2', source: 'shopify', status: 'cancelled', openedAt: now, totalCents: 389900, lines: [line('pRC', 'RCB120 Enclosure', 1, 389900)], ...srv('RC', 'RC-1') });
await put('pos/retail/specialOrders/shp-0', { docNo: 'RC-SO-0', source: 'shopify', status: 'delivered', openedAt: old, totalCents: 389900, lines: [line('pRC', 'RCB120 Enclosure', 1, 389900)], ...srv('RC', 'RC-1', old) });
await put('pos/retail/specialOrders/till-1', { docNo: 'RC-SO-9', source: 'till', status: 'depositPaid', openedAt: now, totalCents: 500000, lines: [line('pRC', 'A till order: counted when it is invoiced, not here', 1, 500000)], ...srv('RC', 'RC-1') });

let server = null;
if (!(await fetch('http://localhost:8788/pos/').then(r => r.ok).catch(() => false))) {
  server = spawn('node', [S + '/server.mjs', REPO], { stdio: 'inherit' });
  for (let i = 0; i < 30; i++) { await new Promise(r => setTimeout(r, 300)); if (await fetch('http://localhost:8788/pos/').then(r => r.ok).catch(() => false)) break; }
}
const call = async (body, token) => { const r = await fetch(FN + 'pos-report', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(body) }); return { http: r.status, ...(await r.json()) }; };
R.mgr = await call({ action: 'profit' }, mgr.idToken); check('profit across the businesses is for the owner', R.mgr.http === 403, R.mgr);
R.p = await call({ action: 'profit' }, own.idToken);
const bf = (R.p.businesses || []).find(x => x.entityId === 'BF'), rc = (R.p.businesses || []).find(x => x.entityId === 'RC');
check('Bellville: sales excl. VAT less refunds, the cost on the day less the refund\'s cost, the margin and markup, one line with no cost', R.p.ok && bf && bf.soldExclCents === 100000 && bf.costCents === 35000 && bf.profitCents === 65000 && bf.profitPct === 65 && bf.markupPct === 185.7 && bf.noCostLines === 1 && bf.refundsExclCents === 20000 && bf.sales === 1, bf);
check('ReptiCube (no VAT): the online order at the product\'s cost, the delivery fee, the cancelled order and the till order left out', rc && rc.soldExclCents === 389900 && rc.costCents === 200000 && rc.profitCents === 189900 && rc.onlineOrders === 1 && rc.onlineExclCents === 389900 && rc.noCostLines === 0 && rc.profitPct === 48.7, rc);
check('together, and sorted by profit; last month is not in it', R.p.total.soldExclCents === 489900 && R.p.total.costCents === 235000 && R.p.total.profitCents === 254900 && R.p.total.noCostLines === 1 && R.p.businesses[0].entityId === 'RC' && R.p.from.slice(8) === '01' && R.p.month === R.p.to.slice(0, 7), R.p.total);
const lastMonth = old.slice(0, 7);
R.prev = await call({ action: 'profit', month: lastMonth }, own.idToken);
if (lastMonth !== now.slice(0, 7) && new Date(Date.now() - 45 * 86400000).getUTCMonth() === Number(lastMonth.slice(5)) - 1) {
  const pb = R.prev.businesses.find(x => x.entityId === 'BF');
  check('a month asked for by name is that whole month', R.prev.ok && R.prev.month === lastMonth && (pb.soldExclCents === 999900 || pb.soldExclCents === 0), pb);
}
console.log(JSON.stringify({ fails, p: R.p.total }, null, 1));
console.log(fails.length ? fails.length + ' FAILED' : 'profit-api: all passed');
if (server) server.kill();
process.exit(fails.length ? 1 : 0);
