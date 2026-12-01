// Retail POS → a portal in the Production Manager. ReptiCube's factory works from the Production Manager (the other
// app, its own database, everything in one document). The owner links the company to "Production Manager: ReptiCube
// portal"; Send to factory then puts the enclosure lines on that portal, as orders with the supplier "ReptiCube
// Factory" (what the staff portal and the supplier's own login show). Started, done and a new date there come back to
// the till; a cancellation and the handover go the other way. Nothing is placed twice, a job deleted there does not
// come back, and the Production Manager's document is only written if nobody saved it in between.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const S = REPO + '/pos/test';
const PID = 'factory-manager-ece82', PM = 'pm-test', FS = 'http://127.0.0.1:8085', AU = 'http://127.0.0.1:9099';
const FN = 'http://localhost:8788/.netlify/functions/';
const R = {}, fails = [];
const check = (n, c, x) => { if (!c) fails.push(n + (x !== undefined ? ' — ' + JSON.stringify(x).slice(0, 500) : '')); };
process.on('unhandledRejection', (e) => { console.log(JSON.stringify({ fails, ...R, crash: String(e && e.stack || e) }, null, 1)); process.exit(1); });
const toFs = (v) => v === null ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : typeof v === 'string' ? { stringValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(toFs) } } : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFs(x)])) } };
const fromFs = (f) => 'stringValue' in f ? f.stringValue : 'integerValue' in f ? parseInt(f.integerValue, 10) : 'booleanValue' in f ? f.booleanValue : 'nullValue' in f ? null : 'arrayValue' in f ? (f.arrayValue.values || []).map(fromFs) : 'mapValue' in f ? Object.fromEntries(Object.entries(f.mapValue.fields || {}).map(([k, x]) => [k, fromFs(x)])) : 'doubleValue' in f ? f.doubleValue : null;
const docs = `${FS}/v1/projects/${PID}/databases/(default)/documents`;
const H = { Authorization: 'Bearer owner', 'content-type': 'application/json' };
const put = (p, data) => fetch(`${docs}/${p}`, { method: 'PATCH', headers: H, body: JSON.stringify({ fields: toFs(data).mapValue.fields }) });
const patchAt = (p, data) => fetch(`${docs}/${p}?` + Object.keys(data).map(k => 'updateMask.fieldPaths=' + k).join('&'), { method: 'PATCH', headers: H, body: JSON.stringify({ fields: toFs(data).mapValue.fields }) });
const getDoc = async (p) => { const r = await (await fetch(`${docs}/${p}`, { headers: H })).json(); return r.fields ? Object.fromEntries(Object.entries(r.fields).map(([k, x]) => [k, fromFs(x)])) : null; };
const listAt = async (p) => { const r = await (await fetch(`${docs}/${p}?pageSize=300`, { headers: H })).json(); return (r.documents || []).map(d => ({ id: d.name.split('/').pop(), ...Object.fromEntries(Object.entries(d.fields || {}).map(([k, x]) => [k, fromFs(x)])) })); };
// the Production Manager's one document, in its own project
const pmUrl = `${FS}/v1/projects/${PM}/databases/(default)/documents/shared-data/production`;
const pmRaw = async () => (await fetch(pmUrl, { headers: H })).json();
const pmGet = async () => { const d = await pmRaw(); return d.fields ? JSON.parse(d.fields.data.stringValue) : null; };
const pmPut = (data) => fetch(pmUrl, { method: 'PATCH', headers: H, body: JSON.stringify({ fields: { data: { stringValue: JSON.stringify(data) }, updatedAt: { stringValue: new Date().toISOString() }, updatedBy: { stringValue: 'jean@shop.co.za' } } }) });
const pmEdit = async (fn) => { const d = await pmGet(); fn(d); await pmPut(d); };
const srv = (e, s = '') => ({ entityId: e, storeId: s, createdBy: 'server', createdAt: '2026-10-21T08:00:00.000Z', deviceId: 'server' });
await fetch(`${FS}/emulator/v1/projects/${PID}/databases/(default)/documents`, { method: 'DELETE' });
await fetch(`${FS}/emulator/v1/projects/${PM}/databases/(default)/documents`, { method: 'DELETE' });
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
// the Production Manager as it stands: Bellville's orders and supplier, a ReptiCube job of its own
const START = { bellville: { orders: [{ id: 'INV-3141-DAYBED', invoice: '3141', customer: 'Suzie Norton', product: 'Daybed', qty: 1, status: 'pending', builder: 'Couch Patato' }], products: {}, inventory: {}, staff: [], manufacturers: [{ id: 'MFG-1', name: 'Couch Patato', email: 'cp@example.com' }] }, pinkfoot: { orders: [], products: {}, inventory: {}, staff: [] }, repticube: { orders: [{ id: 'RC-OLD', invoice: '77', customer: 'Walk-in', product: 'Old job', qty: 1, status: 'pending' }], products: {}, inventory: {}, staff: [] }, fabricLibrary: { keep: true } };
await pmPut(START);

let server = null;
if (!(await fetch('http://localhost:8788/pos/').then(r => r.ok).catch(() => false))) {
  server = spawn('node', [S + '/server.mjs', REPO], { stdio: 'inherit' });
  for (let i = 0; i < 30; i++) { await new Promise(r => setTimeout(r, 300)); if (await fetch('http://localhost:8788/pos/').then(r => r.ok).catch(() => false)) break; }
}
const call = async (fn, body, token = sup.idToken) => { const r = await fetch(FN + fn, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(body) }); return { http: r.status, ...(await r.json()) }; };
const feed = (body = {}) => fetch(FN + 'pos-portal-feed', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
const rc = { entityId: 'RC', storeId: 'RC-1', registerId: '' };
const FO = (id, n) => `companies/pm-repticube/orders/pos-${id}-${n}`;
const line = (n, productId, name, qty, cents) => ({ lineNo: n, productId, variantId: '', itemId: productId, name, qty, unitPriceCents: cents, listPriceCents: cents, lineTotalCents: cents * qty, netCents: cents * qty, discountCents: 0, vatClass: 'standard', spec: {} });
const online = (id, no, lines, more = {}) => put('pos/retail/specialOrders/' + id, { series: 'SO', docNo: 'REPTICUBE-SO-' + no, source: 'shopify', invoiceBy: 'shopify', shopify: { name: '#' + no }, status: 'depositPaid', customerId: 'c1', customerSnapshot: { name: 'Gerrit van Velze', phone: '+27754645291' },
  lines, lineCount: lines.length, totalCents: lines.reduce((s, l) => s + l.netCents, 0), paidCents: lines.reduce((s, l) => s + l.netCents, 0), balanceCents: 0, expectedAt: '2026-12-20', lastPaidAt: '2026-12-01T08:00:00.000Z', openedAt: '2026-12-01T08:00:00.000Z', statusHistory: [], history: [], ...more, ...srv('RC', 'RC-1') });
const rcOrders = async () => (await pmGet()).repticube.orders;

// ---- the link
R.cos = await call('pos-special', { action: 'factoryCompanies', entityId: 'RC' }, own.idToken);
check('the portal is offered before anything exists for it', R.cos.ok && R.cos.companies[0].id === 'pm-repticube' && R.cos.companies[0].name === 'Production Manager: ReptiCube portal' && !(await getDoc('companies/pm-repticube')), R.cos.companies);
R.linkSup = await call('pos-special', { action: 'factoryLink', entityId: 'RC', companyId: 'pm-repticube' }); check('only the owner links', R.linkSup.http === 403, R.linkSup);
R.link = await call('pos-special', { action: 'factoryLink', entityId: 'RC', companyId: 'pm-repticube', only: { categories: ['RCB Range'], words: ['Enclosure'] } }, own.idToken);
const co = await getDoc('companies/pm-repticube');
check('linked: the relay company is made, nobody owns it', R.link.ok && R.link.linked.portal === true && R.link.linked.supplier === 'ReptiCube Factory' && R.link.linked.reached === true && co && co.relay === 'production' && co.ownerUid === '' && co.status === 'free' && (await getDoc('companies/pm-repticube/settings/factory')).orderPrefix === 'RC-', [R.link, co]);
let pm = await pmGet();
check('the supplier "ReptiCube Factory" is in the Production Manager at once, under ReptiCube; nothing else touched', pm.repticube.manufacturers.length === 1 && pm.repticube.manufacturers[0].id === 'MFG-POS-repticube' && pm.repticube.manufacturers[0].name === 'ReptiCube Factory' && pm.repticube.orders.length === 1 && pm.repticube.orders[0].id === 'RC-OLD' && JSON.stringify(pm.bellville) === JSON.stringify(START.bellville) && pm.fabricLibrary.keep === true, pm.repticube);
R.cos2 = await call('pos-special', { action: 'factoryCompanies', entityId: 'RC' }, own.idToken);
check('the card gets it back as a portal, listed once', R.cos2.linked.portal === true && R.cos2.linked.supplier === 'ReptiCube Factory' && R.cos2.companies.filter(c => c.id === 'pm-repticube').length === 1, R.cos2);

// ---- Send to factory: the enclosures on the portal, at once
await online('shp-2990', '000085', [line(1, 'p_rcb120', 'RCB120 PVC Reptile Enclosure – 1200 x 500 x 480 mm · Black', 1, 389900), line(2, 'p_thermo', 'Nomoy NNF-23 Reptile Digital Thermometer', 2, 9900), line(3, '', 'RCV120 Reptile PVC enclosure', 2, 450000), line(4, '', 'Delivery · Standard', 1, 12500)]);
R.send = await call('pos-special', { action: 'factorySend', orderId: 'shp-2990', ...rc });
let os = await rcOrders();
const a = os.find(o => o.id === 'pos-shp-2990-1'), b3 = os.find(o => o.id === 'pos-shp-2990-3');
check('sent: two enclosure lines, and the till is told they are on the portal now', R.send.ok && R.send.order.factory.orders.map(o => o.orderNo).join() === 'RC-1001,RC-1002' && R.send.order.factory.sentLines === 2 && R.send.order.factory.ofLines === 4 && R.send.portal && R.send.portal.now === true && R.send.portal.supplier === 'ReptiCube Factory', [R.send.error, R.send.portal, R.send.order && R.send.order.factory]);
check('on the portal: two ReptiCube orders with the supplier, the till\'s number, the item, how many and the date', os.length === 3 && a && b3 && a.builder === 'ReptiCube Factory' && a.invoice === 'REPTICUBE-SO-000085' && a.product === 'RCB120 PVC Reptile Enclosure – 1200 x 500 x 480 mm · Black' && a.qty === 1 && a.dueDate === '2026-12-20' && a.status === 'pending' && a.paidDate === '2026-12-01' && /Factory no\. RC-1001/.test(a.notes) && b3.qty === 2 && b3.product === 'RCV120 Reptile PVC enclosure' && /RC-1002/.test(b3.notes) && /Line 3 of 4/.test(b3.notes), [a, b3]);
check('the thermometers and the delivery are not there; nor the customer', !os.some(o => /Thermometer|Delivery/.test(o.product)) && !/Gerrit|Velze|754645291/.test(JSON.stringify(os)) && a.customer === 'ReptiCube · Repticube' && a.phone === '' && !/signed off|Deliver to the store/.test(a.notes), a);
const f1 = await getDoc(FO('shp-2990', 1));
check('the relay order knows it is on the portal', f1 && f1.pmPlacedAt && f1.pmOpen === true && f1.status === 'new' && f1.events.some(e => /On the ReptiCube Factory portal/.test(e.what)), f1);
R.again = await call('pos-special', { action: 'factorySend', orderId: 'shp-2990', ...rc });
check('sending again places nothing twice', R.again.ok && (await rcOrders()).length === 3 && (await listAt('companies/pm-repticube/orders')).length === 2, R.again.error);
const before = (await pmRaw()).updateTime;
R.idle = await feed();
check('the feed with nothing to carry does not read the Production Manager, let alone write it', R.idle.ok && R.idle.portals === 1 && R.idle.read === false && R.idle.wrote === false && (await pmRaw()).updateTime === before, R.idle);

// ---- the factory works on the portal: started, a new date, done
await pmEdit(d => { const o = d.repticube.orders.find(x => x.id === 'pos-shp-2990-1'); o.status = 'in-production'; o.dueDate = '2026-12-24'; });
R.sync1 = await call('pos-special', { action: 'factorySync', orderId: 'shp-2990', ...rc });
check('started on the portal, with a later date: the till\'s order is in production, expected the 24th', R.sync1.ok && R.sync1.order.status === 'inProduction' && R.sync1.order.expectedAt === '2026-12-24' && (await getDoc(FO('shp-2990', 1))).status === 'in-production', [R.sync1.error, R.sync1.order && R.sync1.order.status, R.sync1.order && R.sync1.order.expectedAt]);
await pmEdit(d => { const o = d.repticube.orders.find(x => x.id === 'pos-shp-2990-1'); o.builderDone = true; o.builderDoneAt = '2026-12-10'; });
R.sync2 = await call('pos-special', { action: 'factorySync', orderId: 'shp-2990', ...rc });
check('one of the two done: still in production', R.sync2.ok && R.sync2.order.status === 'inProduction' && (await getDoc(FO('shp-2990', 1))).status === 'ready', R.sync2.order && R.sync2.order.status);
await pmEdit(d => { const o = d.repticube.orders.find(x => x.id === 'pos-shp-2990-3'); o.builderDone = true; o.builderDoneAt = '2026-12-11'; });
R.sync3 = await call('pos-special', { action: 'factorySync', orderId: 'shp-2990', ...rc });
check('both marked done on the portal: the till\'s order is ready', R.sync3.ok && R.sync3.order.status === 'ready', R.sync3.order && R.sync3.order.status);
await pmEdit(d => { const o = d.repticube.orders.find(x => x.id === 'pos-shp-2990-3'); o.builderDone = false; });
R.back = await feed({ full: true });
check('put back into production on the portal: the relay order is in production again', R.back.ok && R.back.reopened === 1 && (await getDoc(FO('shp-2990', 3))).status === 'in-production', R.back);
await pmEdit(d => { const o = d.repticube.orders.find(x => x.id === 'pos-shp-2990-3'); o.builderDone = true; });
await feed({ full: true });

// ---- handed to the customer at the till: delivered, and off the portal
await patchAt(FO('shp-2990', 1), { handedOverAt: '2026-12-12T09:00:00.000Z' }); await patchAt(FO('shp-2990', 3), { handedOverAt: '2026-12-12T09:00:00.000Z' });
R.hand = await feed();
os = await rcOrders();
check('handed over: both delivered in the Production Manager, with a note; no longer followed', R.hand.ok && R.hand.delivered === 2 && os.filter(o => /^pos-shp-2990/.test(o.id)).every(o => o.status === 'delivered' && o.deliveredDate === '2026-12-12' && o.builderReceivedAt === '2026-12-12' && o.builderComments.some(c => /Handed to the customer at the till/.test(c.text))) && (await getDoc(FO('shp-2990', 1))).pmOpen === false, [R.hand, os.find(o => o.id === 'pos-shp-2990-1')]);

// ---- cancelled at the till: withdrawn from the portal; a job deleted on the portal does not come back
await online('shp-2991', '000086', [line(1, 'p_rcb120', 'RCB120 PVC Reptile Enclosure', 1, 389900), line(2, 'p_rcb120', 'RCB120 PVC Reptile Enclosure · White', 1, 389900)]);
R.send2 = await call('pos-special', { action: 'factorySend', orderId: 'shp-2991', ...rc });
check('a second order is on the portal', R.send2.ok && (await rcOrders()).filter(o => /^pos-shp-2991/.test(o.id)).length === 2, R.send2.error);
await patchAt(FO('shp-2991', 1), { status: 'cancelled', cancelReason: 'Cancelled at the till: customer changed their mind' });
R.cancel = await feed();
check('cancelled at the till: that line is withdrawn from the portal, the other stays', R.cancel.ok && R.cancel.withdrawn === 1 && !(await rcOrders()).some(o => o.id === 'pos-shp-2991-1') && (await rcOrders()).some(o => o.id === 'pos-shp-2991-2') && (await getDoc(FO('shp-2991', 1))).pmOpen === false, R.cancel);
await pmEdit(d => { d.repticube.orders = d.repticube.orders.filter(o => o.id !== 'pos-shp-2991-2'); });
R.gone = await feed({ full: true });
R.gone2 = await feed({ full: true });
check('deleted on the portal: not put back, and no longer followed', R.gone.ok && !(await rcOrders()).some(o => o.id === 'pos-shp-2991-2') && (await getDoc(FO('shp-2991', 2))).pmOpen === false && R.gone2.placed === 0, [R.gone, R.gone2]);

// ---- the supplier renamed in the Production Manager: new orders follow the name
await pmEdit(d => { d.repticube.manufacturers[0].name = 'RC Workshop'; d.repticube.orders.forEach(o => { if (o.builder === 'ReptiCube Factory') o.builder = 'RC Workshop'; }); });
await online('shp-2992', '000087', [line(1, 'p_rcb120', 'RCB120 PVC Reptile Enclosure', 1, 389900)], { expectedAt: '' });
R.send3 = await call('pos-special', { action: 'factorySend', orderId: 'shp-2992', ...rc });
const o92 = (await rcOrders()).find(o => o.id === 'pos-shp-2992-1');
check('renamed there: the new order carries the new name, and no second supplier is added; with no date it gets a week', R.send3.ok && o92 && o92.builder === 'RC Workshop' && (await pmGet()).repticube.manufacturers.length === 1 && /^\d{4}-\d{2}-\d{2}$/.test(o92.dueDate) && (await getDoc(FO('shp-2992', 1))).dueDate === o92.dueDate, [R.send3.error, o92]);

// ---- a screen saved an older copy over the feed's work (the order and its ledger entry both gone): placed again
await pmEdit(d => { d.repticube.orders = d.repticube.orders.filter(o => o.id !== 'pos-shp-2992-1'); delete d.posPortalImported['pos-shp-2992-1']; });
R.lost = await feed({ full: true });
check('lost there, never deleted there: placed again', R.lost.ok && R.lost.placed === 1 && (await rcOrders()).some(o => o.id === 'pos-shp-2992-1') && (await getDoc(FO('shp-2992', 1))).pmOpen === true, R.lost);
// the same after it was wrongly closed (as an earlier version did): looked at again, and placed again
await pmEdit(d => { d.repticube.orders = d.repticube.orders.filter(o => o.id !== 'pos-shp-2992-1'); delete d.posPortalImported['pos-shp-2992-1']; });
await patchAt(FO('shp-2992', 1), { pmOpen: false });
R.lost2 = await feed({ full: true });
check('closed while it was lost: found again and placed again', R.lost2.ok && R.lost2.placed === 1 && (await rcOrders()).some(o => o.id === 'pos-shp-2992-1') && (await getDoc(FO('shp-2992', 1))).pmOpen === true, R.lost2);
// deleted there on purpose and closed: settled, not read for again
const gone = await getDoc(FO('shp-2991', 2));
check('a job deleted there on purpose is settled', gone.pmOpen === false && !!gone.pmGoneAt, gone);

// ---- somebody saves the Production Manager while the feed works: the feed reads again, and loses nothing of theirs
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8085';
process.env.FACTORY_SERVICE_ACCOUNT = JSON.stringify({ project_id: PID, client_email: 'emulator@test', private_key: '' });
process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({ project_id: PM, client_email: 'emulator@test', private_key: '' });
const { runPortalFeed, applyPortal } = await import(REPO + '/netlify/functions/lib/portal-feed.mjs');
const { readDocMeta, writeDocIf } = await import(REPO + '/netlify/functions/lib/firestore.mjs');
await online('shp-2993', '000088', [line(1, 'p_rcb120', 'RCB120 PVC Reptile Enclosure · Grey', 1, 389900)]);
await put('pos/retail/settings/RC', { ...(await getDoc('pos/retail/settings/RC')), factory: { companyId: '', companyName: '' } });   // unlinked for a moment, so the send below does not run the feed
await put(FO('shp-2993', 1), { source: 'pos', status: 'new', externalRef: 'REPTICUBE-SO-000088', orderNo: 'RC-1006', product: 'RCB120 PVC Reptile Enclosure · Grey', qty: 1, customerName: 'ReptiCube · Repticube', paidDate: '2026-12-01', dueDate: '2026-12-20', notes: '', events: [] });
let reads = 0;
const racing = { read: async () => { const m = await readDocMeta('production'); if (++reads === 1) await pmEdit(d => { d.bellville.orders.push({ id: 'INV-9-NEW', invoice: '9', product: 'Saved by a person meanwhile', status: 'pending' }); }); return m; }, write: (data, meta) => writeDocIf('production', data, 'pos-portal-feed', meta) };
R.race = await runPortalFeed({ pm: racing });
pm = await pmGet();
check('a save in between: the feed reads again; the person\'s order and the new portal order are both there', R.race.ok && reads === 2 && R.race.placed === 1 && pm.bellville.orders.some(o => o.id === 'INV-9-NEW') && pm.repticube.orders.some(o => o.id === 'pos-shp-2993-1'), [R.race, reads]);
// the logic alone: an order cancelled after it was built is kept, with a note
const d0 = { repticube: { orders: [{ id: 'pos-x-1', invoice: 'X', product: 'Built', builder: 'ReptiCube Factory', builderDone: true }], manufacturers: [{ id: 'MFG-POS-repticube', name: 'ReptiCube Factory' }] } };
const ap = applyPortal(d0, { biz: 'repticube', supplier: 'ReptiCube Factory', supplierId: 'MFG-POS-repticube' }, [{ id: 'pos-x-1', status: 'cancelled', pmPlacedAt: 'x', pmOpen: true, cancelReason: 'Cancelled at the till' }]);
check('cancelled after it was built: kept on the portal with a note, and closed', d0.repticube.orders.length === 1 && d0.repticube.orders[0].builderComments.some(c => /Cancelled at the till/.test(c.text)) && ap.patches[0].patch.pmOpen === false && ap.changed, ap);
// the till on a site without the Production Manager's key: told plainly, nothing run
const { pokePortal } = await import(REPO + '/netlify/functions/lib/portal-link.mjs');
const k0 = process.env.FIREBASE_SERVICE_ACCOUNT; delete process.env.FIREBASE_SERVICE_ACCOUNT;
R.nopoke = await pokePortal(); process.env.FIREBASE_SERVICE_ACCOUNT = k0;
check('the till without the key is told which key to add', R.nopoke.ok === false && R.nopoke.configured === false && /add FIREBASE_SERVICE_ACCOUNT/.test(R.nopoke.error) && /goes across by itself once the key is there/.test(R.nopoke.error), R.nopoke);
R.okpoke = await pokePortal();
check('with both keys the till runs the feed itself', R.okpoke.ok === true && R.okpoke.configured === true, R.okpoke);
// a site without the Production Manager's key says so, and does nothing
const { handler } = await import(REPO + '/netlify/functions/pos-portal-feed.mjs');
const keep = process.env.FIREBASE_SERVICE_ACCOUNT; delete process.env.FIREBASE_SERVICE_ACCOUNT;
R.nokey = JSON.parse((await handler({ httpMethod: 'POST', body: '{}' })).body); process.env.FIREBASE_SERVICE_ACCOUNT = keep;
check('where the key is not set the feed says so', R.nokey.ok === false && R.nokey.configured === false && /FIREBASE_SERVICE_ACCOUNT/.test(R.nokey.error), R.nokey);

console.log(JSON.stringify({ fails, ...R }, null, 1).slice(0, 6000));
console.log(fails.length ? fails.length + ' FAILED' : 'portal-feed-api: all passed');
if (server) server.kill();
process.exit(fails.length ? 1 : 0);
