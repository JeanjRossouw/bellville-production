// Retail POS: a company that sends the factory only what the factory makes. ReptiCube sells mostly ready stock;
// its enclosures are built at its own factory (a Factory Manager company). The factory link says which lines go:
// products in chosen categories, or lines named with chosen words. Sending an online order then places factory
// orders for the enclosures only; the thermometers and the delivery stay at the shop; an order with nothing for the
// factory is refused and nothing is written; the factory's progress still moves the order along.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const S = REPO + '/pos/test';
const PID = 'factory-manager-ece82', FS = 'http://127.0.0.1:8085', AU = 'http://127.0.0.1:9099';
const FN = 'http://localhost:8788/.netlify/functions/';
const R = {}, fails = [];
const check = (n, c, x) => { if (!c) fails.push(n + (x !== undefined ? ' — ' + JSON.stringify(x).slice(0, 400) : '')); };
process.on('unhandledRejection', (e) => { console.log(JSON.stringify({ fails, ...R, crash: String(e && e.message || e) }, null, 1)); process.exit(1); });
const toFs = (v) => v === null ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : typeof v === 'string' ? { stringValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(toFs) } } : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFs(x)])) } };
const fromFs = (f) => 'stringValue' in f ? f.stringValue : 'integerValue' in f ? parseInt(f.integerValue, 10) : 'booleanValue' in f ? f.booleanValue : 'nullValue' in f ? null : 'arrayValue' in f ? (f.arrayValue.values || []).map(fromFs) : 'mapValue' in f ? Object.fromEntries(Object.entries(f.mapValue.fields || {}).map(([k, x]) => [k, fromFs(x)])) : 'doubleValue' in f ? f.doubleValue : null;
const docs = `${FS}/v1/projects/${PID}/databases/(default)/documents`;
const H = { Authorization: 'Bearer owner', 'content-type': 'application/json' };
const put = (p, data) => fetch(`${docs}/${p}`, { method: 'PATCH', headers: H, body: JSON.stringify({ fields: toFs(data).mapValue.fields }) });
const patchAt = (p, data) => fetch(`${docs}/${p}?` + Object.keys(data).map(k => 'updateMask.fieldPaths=' + k).join('&'), { method: 'PATCH', headers: H, body: JSON.stringify({ fields: toFs(data).mapValue.fields }) });
const getDoc = async (p) => { const r = await (await fetch(`${docs}/${p}`, { headers: H })).json(); return r.fields ? Object.fromEntries(Object.entries(r.fields).map(([k, x]) => [k, fromFs(x)])) : null; };
const listAt = async (p) => { const r = await (await fetch(`${docs}/${p}?pageSize=300`, { headers: H })).json(); return (r.documents || []).map(d => ({ id: d.name.split('/').pop(), ...Object.fromEntries(Object.entries(d.fields || {}).map(([k, x]) => [k, fromFs(x)])) })); };
const srv = (e, s = '') => ({ entityId: e, storeId: s, createdBy: 'server', createdAt: '2026-10-21T08:00:00.000Z', deviceId: 'server' });
await fetch(`${FS}/emulator/v1/projects/${PID}/databases/(default)/documents`, { method: 'DELETE' });
await fetch(`${AU}/emulator/v1/projects/${PID}/accounts`, { method: 'DELETE' });
const mk = async (email) => (await (await fetch(`${AU}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'secret123', returnSecureToken: true }) })).json());
const own = await mk('owner@shop.co.za'), sup = await mk('sam@shop.co.za');
await put('pos/retail/users/' + own.localId, { email: 'owner@shop.co.za', name: 'Jean', role: 'owner', active: true, entityIds: [], storeIds: [], defaultStoreId: '', pinSet: false, ...srv('*') });
await put('pos/retail/users/' + sup.localId, { email: 'sam@shop.co.za', name: 'Sam', role: 'supervisor', active: true, entityIds: ['RC'], storeIds: ['RC-1'], defaultStoreId: 'RC-1', pinSet: false, ...srv('RC') });
await put('pos/retail/entities/RC', { legalName: 'ReptiCube', tradingName: 'ReptiCube', vatRegistered: false, invoicePrefix: 'REPTICUBE', specialOrderPrefix: 'REPTICUBE-SO', active: true, ...srv('RC') });
await put('pos/retail/settings/RC', { vat: { rates: [{ rateBp: 1500, effectiveFrom: '2018-04-01' }] }, ...srv('RC') });
await put('pos/retail/stores/RC-1', { entityId: 'RC', name: 'Repticube', phone: '021 555 0200', address: { line1: '22 Northumberland St', city: 'Bellville', code: '7530' }, active: true, paymentMethods: ['cash', 'card'], ...srv('RC', 'RC-1') });
const prod = (id, o) => put('pos/retail/products/' + id, { sku: '', barcodes: [], category: '', brand: '', type: 'stock', vatClass: 'standard', trackStock: true, costCents: 0, priceCents: 0, hasVariants: false, archived: false, ...o, ...srv('RC') });
await prod('p_rcb120', { name: 'RCB120 PVC Reptile Enclosure – 1200 x 500 x 480 mm', sku: 'RCB120', category: 'RCB Range', priceCents: 389900 });
await prod('p_thermo', { name: 'Nomoy NNF-23 Reptile Digital Thermometer', sku: 'NNF-23', category: 'Thermometers', priceCents: 9900 });
await prod('p_hide', { name: 'Large Hide 40cm x 30cm x 12cm', sku: 'HIDE-L', category: 'Hide', priceCents: 25000 });
// the factory: a Factory Manager company of its own
await put('companies/RCFAC', { name: 'ReptiCube Factory', ownerUid: 'x', plan: 'free', status: 'free', createdAt: '2026-01-01T00:00:00.000Z' });
await put('companies/RCFAC/settings/factory', { name: 'ReptiCube Factory', orderPrefix: 'RC-', firstOrderNo: 101, leadDays: 7, vatRegistered: false });

let server = null;
if (!(await fetch('http://localhost:8788/pos/').then(r => r.ok).catch(() => false))) {
  server = spawn('node', [S + '/server.mjs', REPO], { stdio: 'inherit' });
  for (let i = 0; i < 30; i++) { await new Promise(r => setTimeout(r, 300)); if (await fetch('http://localhost:8788/pos/').then(r => r.ok).catch(() => false)) break; }
}
const call = async (fn, body, token = sup.idToken) => { const r = await fetch(FN + fn, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(body) }); return { http: r.status, ...(await r.json()) }; };
const rc = { entityId: 'RC', storeId: 'RC-1', registerId: '' };
const FO = (id, n) => `companies/RCFAC/orders/pos-${id}-${n}`;
// an online order as the Shopify link brings it in: a sales order, paid via Shopify
const line = (n, productId, name, qty, cents) => ({ lineNo: n, productId, variantId: '', itemId: productId, name, qty, unitPriceCents: cents, listPriceCents: cents, lineTotalCents: cents * qty, netCents: cents * qty, discountCents: 0, vatClass: 'standard', spec: {} });
const online = (id, no, lines) => put('pos/retail/specialOrders/' + id, { series: 'SO', docNo: 'REPTICUBE-SO-' + no, source: 'shopify', invoiceBy: 'shopify', shopify: { name: '#' + no }, status: 'depositPaid', customerId: 'c1', customerSnapshot: { name: 'Gerrit van Velze', phone: '+27754645291' },
  lines, lineCount: lines.length, totalCents: lines.reduce((s, l) => s + l.netCents, 0), paidCents: lines.reduce((s, l) => s + l.netCents, 0), balanceCents: 0, expectedAt: '2026-12-20', lastPaidAt: '2026-12-01T08:00:00.000Z', openedAt: '2026-12-01T08:00:00.000Z', statusHistory: [], history: [], ...srv('RC', 'RC-1') });

// ---- the link: which lines the factory makes
R.linkSup = await call('pos-special', { action: 'factoryLink', entityId: 'RC', companyId: 'RCFAC', only: { categories: ['RCB Range'], words: [] } }); check('only the owner sets the factory link', R.linkSup.http === 403, R.linkSup);
R.link = await call('pos-special', { action: 'factoryLink', entityId: 'RC', companyId: 'RCFAC', only: { categories: ['RC Range', 'RCA Range', 'RCB Range', 'RCV Range', ' rcb range ', ''], words: ['Enclosure'] } }, own.idToken);
const st1 = (await getDoc('pos/retail/settings/RC')).factory;
check('linked to the ReptiCube factory, taking only the four range categories and anything named Enclosure', R.link.ok && R.link.linked.companyName === 'ReptiCube Factory' && st1.companyId === 'RCFAC' && st1.only.categories.join('|') === 'RC Range|RCA Range|RCB Range|RCV Range|rcb range' && st1.only.words.join() === 'Enclosure', [R.link, st1]);
R.cos = await call('pos-special', { action: 'factoryCompanies', entityId: 'RC' }, own.idToken);
check('the settings card gets the choice back', R.cos.ok && R.cos.linked.only.words[0] === 'Enclosure' && R.cos.companies.some(c => c.id === 'RCFAC'), R.cos.linked);
R.relink = await call('pos-special', { action: 'factoryLink', entityId: 'RC', companyId: 'RCFAC' }, own.idToken);
check('saving the link again without saying keeps the choice', R.relink.ok && (await getDoc('pos/retail/settings/RC')).factory.only.words[0] === 'Enclosure', (await getDoc('pos/retail/settings/RC')).factory);

// ---- an online order with an enclosure (a product in the range), accessories, an enclosure the till has no product for, and the delivery
await online('shp-2990', '000085', [line(1, 'p_rcb120', 'RCB120 PVC Reptile Enclosure – 1200 x 500 x 480 mm · Black', 1, 389900), line(2, 'p_thermo', 'Nomoy NNF-23 Reptile Digital Thermometer', 2, 9900), line(3, '', 'RCV120 Reptile PVC enclosure', 2, 450000), line(4, 'p_hide', 'Large Hide 40cm x 30cm x 12cm', 1, 25000), line(5, '', 'Delivery · Standard', 1, 12500)]);
R.send = await call('pos-special', { action: 'factorySend', orderId: 'shp-2990', ...rc });
const fos = await listAt('companies/RCFAC/orders');
check('Send to factory places the two enclosure lines only: RC-101 and RC-102, each keeping its own line number', R.send.ok && R.send.order.factory.companyName === 'ReptiCube Factory' && R.send.order.factory.orders.length === 2 && R.send.order.factory.orders.map(o => o.lineNo).join() === '1,3' && R.send.order.factory.orders.map(o => o.orderNo).join() === 'RC-101,RC-102' && R.send.order.factory.sentLines === 2 && R.send.order.factory.ofLines === 5 && R.send.order.factoryRef === 'RC-101, RC-102' && fos.length === 2, [R.send.error, R.send.order && R.send.order.factory, fos.map(o => o.id)]);
const fo1 = await getDoc(FO('shp-2990', 1)), fo3 = await getDoc(FO('shp-2990', 3));
check('the factory orders: what to build, how many, for the store, by when, with the till’s order number', fo1 && fo1.product === 'RCB120 PVC Reptile Enclosure – 1200 x 500 x 480 mm · Black' && fo1.qty === 1 && fo1.externalRef === 'REPTICUBE-SO-000085' && fo1.customerName === 'ReptiCube · Repticube' && fo1.dueDate === '2026-12-20' && fo1.status === 'new' && fo3 && fo3.product === 'RCV120 Reptile PVC enclosure' && fo3.qty === 2 && fo3.posLineNo === 3, [fo1 && fo1.product, fo3 && fo3.product]);
check('the thermometers, the hide and the delivery did not go; nor the customer’s name', !(await getDoc(FO('shp-2990', 2))) && !(await getDoc(FO('shp-2990', 4))) && !(await getDoc(FO('shp-2990', 5))) && !/Gerrit|Velze|754645291|Thermometer|Hide 40|Delivery ·/.test(JSON.stringify(fos)));
R.again = await call('pos-special', { action: 'factorySend', orderId: 'shp-2990', ...rc });
check('sending again places nothing twice', R.again.ok && (await listAt('companies/RCFAC/orders')).length === 2 && R.again.order.factory.orders.map(o => o.orderNo).join() === 'RC-101,RC-102', R.again.error);

// ---- an order with nothing the factory makes: refused, nothing written, not left for the schedule to retry
await online('shp-2991', '000086', [line(1, 'p_thermo', 'Nomoy NNF-23 Reptile Digital Thermometer', 3, 9900), line(2, '', 'Delivery · Standard', 1, 12500)]);
R.none = await call('pos-special', { action: 'factorySend', orderId: 'shp-2991', ...rc });
const o91 = await getDoc('pos/retail/specialOrders/shp-2991');
check('nothing for the factory on it: said so, nothing sent, nothing marked', R.none.http === 400 && /Nothing on REPTICUBE-SO-000086 is made at ReptiCube Factory/.test(R.none.error) && /Enclosure/.test(R.none.error) && (await listAt('companies/RCFAC/orders')).length === 2 && !o91.factory, [R.none, o91.factory]);
R.sched = await call('pos-factory-sync', {});
check('the schedule leaves it alone', R.sched.ok && (await listAt('companies/RCFAC/orders')).length === 2 && !(await getDoc('pos/retail/specialOrders/shp-2991')).factory, R.sched);

// ---- the factory builds them: the order moves along at the till
await patchAt(FO('shp-2990', 1), { status: 'in-production' });
R.sync1 = await call('pos-special', { action: 'factorySync', orderId: 'shp-2990', ...rc });
check('one enclosure in production: the order is in production', R.sync1.ok && R.sync1.order.status === 'inProduction', R.sync1.order && R.sync1.order.status);
await patchAt(FO('shp-2990', 1), { status: 'ready' }); await patchAt(FO('shp-2990', 3), { status: 'ready' });
R.sync2 = await call('pos-special', { action: 'factorySync', orderId: 'shp-2990', ...rc });
check('both built: the order is ready (the lines that never went do not hold it back)', R.sync2.ok && R.sync2.order.status === 'ready', R.sync2.order && R.sync2.order.status);

// ---- every line again: the choice cleared
R.all = await call('pos-special', { action: 'factoryLink', entityId: 'RC', companyId: 'RCFAC', only: { categories: [], words: [] } }, own.idToken);
check('the choice cleared: every line goes again', R.all.ok && R.all.linked.only === null && !(await getDoc('pos/retail/settings/RC')).factory.only, (await getDoc('pos/retail/settings/RC')).factory);
await online('shp-2992', '000087', [line(1, 'p_thermo', 'Nomoy NNF-23 Reptile Digital Thermometer', 1, 9900), line(2, 'p_hide', 'Large Hide 40cm x 30cm x 12cm', 1, 25000)]);
R.sendAll = await call('pos-special', { action: 'factorySend', orderId: 'shp-2992', ...rc });
check('with no choice, both lines of an order become factory orders, as before', R.sendAll.ok && R.sendAll.order.factory.orders.length === 2 && R.sendAll.order.factory.sentLines === 2 && R.sendAll.order.factory.ofLines === 2, R.sendAll.error);

console.log(JSON.stringify({ fails, ...R }, null, 1).slice(0, 5000));
console.log(fails.length ? fails.length + ' FAILED' : 'factory-only-api: all passed');
if (server) server.kill();
process.exit(fails.length ? 1 : 0);
