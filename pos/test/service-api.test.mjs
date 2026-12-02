// Retail POS: the customer service log (pos-service). Any member logs a follow-up, a complaint, a query or a compliment,
// against an order of the company or with only a client's name; the server stamps who and reads the order's own number
// and client; a complaint or a note with a day to follow up stays open until it is resolved with what was done; a
// manager deletes a mistake; the list is the company's open notes and the last months; another company sees none.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const S = REPO + '/pos/test';
const PID = 'factory-manager-ece82', FS = 'http://127.0.0.1:8085', AU = 'http://127.0.0.1:9099';
const FN = 'http://localhost:8788/.netlify/functions/';
const R = {}, fails = [];
const check = (n, c, x) => { if (!c) fails.push(n + (x !== undefined ? ' — ' + JSON.stringify(x).slice(0, 400) : '')); };
process.on('unhandledRejection', (e) => { console.log(JSON.stringify({ fails, ...R, crash: String(e && e.stack || e) }, null, 1)); process.exit(1); });
const toFs = (v) => v === null ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : typeof v === 'string' ? { stringValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(toFs) } } : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFs(x)])) } };
const fromFs = (f) => 'stringValue' in f ? f.stringValue : 'integerValue' in f ? parseInt(f.integerValue, 10) : 'booleanValue' in f ? f.booleanValue : 'nullValue' in f ? null : 'arrayValue' in f ? (f.arrayValue.values || []).map(fromFs) : 'mapValue' in f ? Object.fromEntries(Object.entries(f.mapValue.fields || {}).map(([k, x]) => [k, fromFs(x)])) : 'doubleValue' in f ? f.doubleValue : null;
const docs = `${FS}/v1/projects/${PID}/databases/(default)/documents`;
const H = { Authorization: 'Bearer owner', 'content-type': 'application/json' };
const put = (p, data) => fetch(`${docs}/${p}`, { method: 'PATCH', headers: H, body: JSON.stringify({ fields: toFs(data).mapValue.fields }) });
const getDoc = async (p) => { const r = await (await fetch(`${docs}/${p}`, { headers: H })).json(); return r.fields ? Object.fromEntries(Object.entries(r.fields).map(([k, x]) => [k, fromFs(x)])) : null; };
const listAt = async (p) => { const r = await (await fetch(`${docs}/${p}?pageSize=300`, { headers: H })).json(); return (r.documents || []).map(d => ({ id: d.name.split('/').pop(), ...Object.fromEntries(Object.entries(d.fields || {}).map(([k, x]) => [k, fromFs(x)])) })); };
const srv = (e, s = '') => ({ entityId: e, storeId: s, createdBy: 'server', createdAt: '2026-10-21T08:00:00.000Z', deviceId: 'server' });
await fetch(`${FS}/emulator/v1/projects/${PID}/databases/(default)/documents`, { method: 'DELETE' });
await fetch(`${AU}/emulator/v1/projects/${PID}/accounts`, { method: 'DELETE' });
const mk = async (email) => (await (await fetch(`${AU}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'secret123', returnSecureToken: true }) })).json());
const cash = await mk('sipho@shop.co.za'), mgr = await mk('mia@shop.co.za'), other = await mk('pf@shop.co.za');
await put('pos/retail/users/' + cash.localId, { email: 'sipho@shop.co.za', name: 'Sipho', role: 'cashier', active: true, entityIds: ['RC'], storeIds: ['RC-1'], defaultStoreId: 'RC-1', pinSet: false, ...srv('RC') });
await put('pos/retail/users/' + mgr.localId, { email: 'mia@shop.co.za', name: 'Mia', role: 'manager', active: true, entityIds: ['RC'], storeIds: ['RC-1'], defaultStoreId: 'RC-1', pinSet: false, ...srv('RC') });
await put('pos/retail/users/' + other.localId, { email: 'pf@shop.co.za', name: 'Leoni', role: 'manager', active: true, entityIds: ['PF'], storeIds: ['PF-1'], defaultStoreId: 'PF-1', pinSet: false, ...srv('PF') });
for (const [id, name] of [['RC', 'ReptiCube'], ['PF', 'Pinkfoot']]) {
  await put('pos/retail/entities/' + id, { legalName: name, tradingName: name, vatRegistered: false, invoicePrefix: id, specialOrderPrefix: id + '-SO', active: true, ...srv(id) });
  await put('pos/retail/settings/' + id, { vat: { rates: [{ rateBp: 1500, effectiveFrom: '2018-04-01' }] }, ...srv(id) });
  await put('pos/retail/stores/' + id + '-1', { entityId: id, name, active: true, paymentMethods: ['cash'], ...srv(id, id + '-1') });
}
const line = (n, name, qty) => ({ lineNo: n, productId: '', name, qty, unitPriceCents: 100000, netCents: 100000 * qty, spec: {} });
await put('pos/retail/specialOrders/so1', { docNo: 'RC-SO-000153', status: 'depositPaid', customerId: 'c1', customerSnapshot: { name: 'Isabelle Bruyns', phone: '0825550153' }, lines: [line(1, 'RCB120 Enclosure', 1), { ...line(2, 'Delivery · Standard', 1), delivery: true }], factory: { companyName: 'Production Manager: ReptiCube portal', orders: [] }, ...srv('RC', 'RC-1') });
await put('pos/retail/salesOrders/sa1', { docNo: 'RC-000777', status: 'open', customerId: 'c2', customerSnapshot: { name: 'Gerrit van Velze', phone: '0754645291' }, lines: [line(1, 'Custom vivarium', 1)], ...srv('RC', 'RC-1') });
await put('pos/retail/specialOrders/pf1', { docNo: 'PF-SO-000001', status: 'depositPaid', customerSnapshot: { name: 'Someone Else' }, lines: [line(1, 'Rocking chair', 1)], ...srv('PF', 'PF-1') });

let server = null;
if (!(await fetch('http://localhost:8788/pos/').then(r => r.ok).catch(() => false))) {
  server = spawn('node', [S + '/server.mjs', REPO], { stdio: 'inherit' });
  for (let i = 0; i < 30; i++) { await new Promise(r => setTimeout(r, 300)); if (await fetch('http://localhost:8788/pos/').then(r => r.ok).catch(() => false)) break; }
}
const call = async (body, token = cash.idToken, w = { entityId: 'RC', storeId: 'RC-1', registerId: '' }) => { const r = await fetch(FN + 'pos-service', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ ...body, ...w }) }); return { http: r.status, ...(await r.json()) }; };

// ---- logging
R.noText = await call({ action: 'add', kind: 'followup', orderColl: 'specialOrders', orderId: 'so1' }); check('a note needs words', R.noText.http === 400 && /Write what was said/.test(R.noText.error), R.noText);
R.noKind = await call({ action: 'add', kind: 'rant', text: 'x' }); check('…and a kind', R.noKind.http === 400, R.noKind);
R.nobody = await call({ action: 'add', kind: 'query', text: 'Asked about lead times' }); check('…and an order or a client', R.nobody.http === 400 && /Pick the order, or type the client/.test(R.nobody.error), R.nobody);
R.future = await call({ action: 'add', kind: 'query', text: 'x', customerName: 'A', at: new Date(Date.now() + 3600000).toISOString() }); check('a time still to come is refused', R.future.http === 400 && /still to come/.test(R.future.error), R.future);
R.foreign = await call({ action: 'add', kind: 'complaint', text: 'x', orderColl: 'specialOrders', orderId: 'pf1' }); check('another company’s order cannot be noted', R.foreign.http === 404, R.foreign);
const when = new Date(Date.now() - 2 * 3600000).toISOString();
R.c1 = await call({ action: 'add', kind: 'complaint', reason: 'Late delivery', how: 'WhatsApp', at: when, text: 'Promised for the 20th, still not delivered.', orderColl: 'specialOrders', orderId: 'so1', customerName: 'Wrong Name Typed', phone: '' });
const n1 = R.c1.note;
check('a complaint on an order: the order’s number, items and factory are read by the server; it is open; who and when are stamped', R.c1.ok && n1.kind === 'complaint' && n1.reason === 'Late delivery' && n1.how === 'WhatsApp' && n1.docNo === 'RC-SO-000153' && n1.what === '1 × RCB120 Enclosure' && n1.factory === 'Production Manager: ReptiCube portal' && n1.customerId === 'c1' && n1.phone === '0825550153' && n1.status === 'open' && n1.byName === 'Sipho' && n1.byUid === cash.localId && n1.at === when && n1.ym === when.slice(0, 7) && n1.entityId === 'RC' && n1.storeId === 'RC-1', n1);
check('the client’s name may be corrected by the person logging it', n1.customerName === 'Wrong Name Typed');
R.f1 = await call({ action: 'add', kind: 'followup', how: 'Call', text: 'Phoned to confirm Friday. No answer.', orderColl: 'salesOrders', orderId: 'sa1', followUpOn: '2026-12-05' });
check('a follow-up on a paid sales order, with a day to phone again, stays open', R.f1.ok && R.f1.note.docNo === 'RC-000777' && R.f1.note.customerName === 'Gerrit van Velze' && R.f1.note.status === 'open' && R.f1.note.followUpOn === '2026-12-05' && R.f1.note.reason === '' && R.f1.note.factory === '', R.f1.note);
R.g1 = await call({ action: 'add', kind: 'compliment', how: 'In person', text: 'Loves the enclosure.', customerName: 'Walk-in Thabo', phone: '0821112222' }, mgr.idToken);
check('a compliment with no order, by the client’s name, is not left open', R.g1.ok && R.g1.note.status === '' && R.g1.note.docNo === '' && R.g1.note.customerName === 'Walk-in Thabo' && R.g1.note.byName === 'Mia', R.g1.note);
R.q1 = await call({ action: 'add', kind: 'query', reason: 'Late delivery', text: 'Asked about lead times.', customerName: 'Caller' });
check('a reason is kept only on a complaint', R.q1.ok && R.q1.note.reason === '' && R.q1.note.status === '', R.q1.note);

// ---- the list
R.list = await call({ action: 'list', months: 1 });
check('the list: the company’s four notes, newest first', R.list.ok && R.list.notes.length === 4 && R.list.notes[R.list.notes.length - 1].id === n1.id && R.list.notes.filter(n => n.status === 'open').length === 2, R.list.notes && R.list.notes.map(n => n.kind));
R.listPf = await call({ action: 'list', months: 12 }, other.idToken, { entityId: 'PF', storeId: 'PF-1', registerId: '' });
check('another company sees none of them', R.listPf.ok && R.listPf.notes.length === 0, R.listPf);
R.peek = await call({ action: 'list' }, other.idToken); check('…and cannot ask for this company’s', R.peek.http === 403 || R.peek.http === 404 || (R.peek.ok && R.peek.notes.length === 0), R.peek);
// an old open complaint is always in the list, however old; an old closed one only when the months reach it
await put('pos/retail/serviceNotes/old-open', { at: '2026-03-02T09:00:00.000Z', ym: '2026-03', kind: 'complaint', reason: 'Damaged or faulty', text: 'Cracked glass', status: 'open', customerName: 'Old Client', byName: 'Mia', ...srv('RC', 'RC-1') });
await put('pos/retail/serviceNotes/old-done', { at: '2026-03-03T09:00:00.000Z', ym: '2026-03', kind: 'complaint', reason: 'Other', text: 'Sorted', status: 'done', resolution: 'x', customerName: 'Old Client 2', byName: 'Mia', ...srv('RC', 'RC-1') });
R.list1 = await call({ action: 'list', months: 1 }); R.list12 = await call({ action: 'list', months: 12 });
check('an open note from long ago is still listed; a closed one only when the months reach back', R.list1.notes.some(n => n.id === 'old-open') && !R.list1.notes.some(n => n.id === 'old-done') && R.list12.notes.some(n => n.id === 'old-done') && R.list12.notes.length === 6, [R.list1.notes.length, R.list12.notes.length]);

// ---- resolved, reopened, deleted
R.res0 = await call({ action: 'resolve', noteId: n1.id, resolution: ' ' }); check('resolving needs what was done', R.res0.http === 400, R.res0);
R.res = await call({ action: 'resolve', noteId: n1.id, resolution: 'Factory delivers Friday; free delivery given.' }, mgr.idToken);
check('resolved: what was done, by whom and when; and it leaves the open ones', R.res.ok && R.res.note.status === 'done' && /free delivery/.test(R.res.note.resolution) && R.res.note.resolvedByName === 'Mia' && !!R.res.note.resolvedAt && (await call({ action: 'list', months: 1 })).notes.filter(n => n.status === 'open' && n.id === n1.id).length === 0, R.res.note);
R.resPf = await call({ action: 'resolve', noteId: R.f1.note.id, resolution: 'x' }, other.idToken, { entityId: 'PF', storeId: 'PF-1', registerId: '' }); check('another company cannot touch a note', R.resPf.http === 404, R.resPf);
R.reopen = await call({ action: 'reopen', noteId: n1.id }); check('opened again', R.reopen.ok && R.reopen.note.status === 'open', R.reopen.note);
R.del0 = await call({ action: 'remove', noteId: R.q1.note.id }); check('a cashier cannot delete a note', R.del0.http === 403 && !!(await getDoc('pos/retail/serviceNotes/' + R.q1.note.id)), R.del0);
R.del = await call({ action: 'remove', noteId: R.q1.note.id }, mgr.idToken); check('a manager deletes a mistake', R.del.ok && !(await getDoc('pos/retail/serviceNotes/' + R.q1.note.id)), R.del);
const audits = (await listAt('pos/retail/auditLog')).filter(a => /^service\./.test(a.action));
check('each step is on the audit log, the deleted note’s words kept there', ['service.add', 'service.resolve', 'service.reopen', 'service.remove'].every(a => audits.some(x => x.action === a)) && audits.some(a => a.action === 'service.remove' && /lead times/.test(JSON.stringify(a.details))), audits.map(a => a.action));

console.log(JSON.stringify({ fails }, null, 1));
console.log(fails.length ? fails.length + ' FAILED' : 'service-api: all passed');
if (server) server.kill();
process.exit(fails.length ? 1 : 0);
