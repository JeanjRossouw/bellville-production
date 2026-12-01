// Retail POS → Factory Manager, for any POS document that carries
// made-to-order lines (a custom order in specialOrders, a sales order in
// salesOrders): the push when a person sends it (never by itself), the status
// read back, the schedule's retry of a send that failed, and the cancellation. The document needs id, docNo,
// entityId, storeId, lines [ { qty, name, netCents, note, spec } ],
// expectedAt and lastPaidAt; it gets factory {…} and factoryRef.
import { getDoc, getDocs, patchDoc, nowIso, audit, Reject } from './pos.mjs';
import { factoryCfg, sendOrder, readOrders, posStatusOf, cancelOrders, lineForFactory } from './factory-link.mjs';

export const KIND_LABEL = { custom: 'Custom order', sales: 'Sales order' };
export const histOf = (doc, status, byName, source, note, now) => [...(doc.statusHistory || []), { status, at: now, byName, source, note: note || '' }].slice(-50);
const row = (ctx, action, coll, doc, details) => audit({ action, docType: coll === 'salesOrders' ? 'salesOrder' : 'specialOrder', docId: doc.id, docNo: doc.docNo, actorUid: ctx.user.id, actorName: ctx.user.name, details, entityId: ctx.entityId, storeId: ctx.storeId, deviceId: ctx.deviceId });

// who asked for it to go: kept, so the schedule retries only what a person sent
const asked = (ctx, doc) => doc.factory && doc.factory.requestedAt ? { requestedAt: doc.factory.requestedAt, requestedBy: doc.factory.requestedBy || '' } : { requestedAt: nowIso(), requestedBy: ctx.user.name };
// the document written into the linked factory company, when a person sends it; a failure is kept on the document and tried again by the schedule
export async function pushToFactory(ctx, coll, doc, kind = 'custom') {
  const cfg = factoryCfg(ctx.settings);
  if (!cfg) return doc;    // no factory linked: the till moves the status by hand
  // where the company sends only what the factory makes: the lines that qualify, by their product's category or their name
  let only = null;
  if (cfg.only) {
    const ids = [...new Set((doc.lines || []).map(l => l.productId).filter(Boolean))];
    const products = ids.length ? await getDocs('products', ids) : new Map();
    only = new Set((doc.lines || []).map((l, i) => lineForFactory(cfg.only, l, products.get(l.productId)) ? i + 1 : 0).filter(Boolean));
    if (!only.size) throw new Reject(400, `Nothing on ${doc.docNo} is made at ${cfg.companyName || 'the factory'}: it takes only ${[cfg.only.categories.length ? 'the categories ' + cfg.only.categories.join(', ') : '', cfg.only.words.length ? 'items named ' + cfg.only.words.join(', ') : ''].filter(Boolean).join(' and ')}. Nothing was sent.`);
  }
  const store = ctx.store || (await getDoc('stores', doc.storeId)) || { id: doc.storeId, name: doc.storeId };
  try {
    const sent = await sendOrder(cfg.companyId, doc, { ...ctx.entity, id: ctx.entityId }, { ...store, id: doc.storeId }, kind, only);
    const factory = { ...asked(ctx, doc), companyId: cfg.companyId, companyName: cfg.companyName, customerId: sent.customerId, orders: sent.orders, sentLines: sent.orders.length, ofLines: (doc.lines || []).length, sentAt: doc.factory && doc.factory.sentAt ? doc.factory.sentAt : nowIso(), lastCheckedAt: nowIso(), error: '' };
    const factoryRef = sent.orders.map(o => o.orderNo).filter(Boolean).join(', ');
    const patch = { factory, factoryRef, updatedAt: nowIso() };
    await patchDoc(coll, doc.id, patch);
    await row(ctx, (coll === 'salesOrders' ? 'salesOrder' : 'specialOrder') + '.factorySent', coll, doc, { companyId: cfg.companyId, orders: factoryRef });
    return { ...doc, ...patch };
  } catch (e) {
    console.error('factory send', e.message);
    const factory = { ...(doc.factory || {}), ...asked(ctx, doc), companyId: cfg.companyId, companyName: cfg.companyName, error: 'Not at the factory yet: ' + String(e.message).slice(0, 200) + '. It will be tried again.' };
    await patchDoc(coll, doc.id, { factory }).catch(() => {});
    await row(ctx, (coll === 'salesOrders' ? 'salesOrder' : 'specialOrder') + '.factoryFailed', coll, doc, { error: String(e.message).slice(0, 200) }).catch(() => {});
    return { ...doc, factory };
  }
}
// the schedule's retry of a send a person asked for that failed: the same push, with the entity and settings read here
export async function pushForSchedule(entity, settings, coll, doc, kind) {
  const store = await getDoc('stores', doc.storeId);
  const ctx = { entityId: doc.entityId, storeId: doc.storeId, entity: { ...entity, id: entity.id }, settings, store: { ...(store || { name: doc.storeId }), id: doc.storeId }, user: { id: 'server', name: 'Schedule' }, deviceId: 'server' };
  return pushToFactory(ctx, coll, doc, kind);
}
// the factory's status read back; the document moved forward when the factory has.
// `forward` says which steps the factory may cause from each status.
export async function syncFromFactory(coll, doc, forward) {
  const orders = await readOrders(doc.factory.companyId, doc.factory.orders);
  const now = nowIso();
  const factory = { ...doc.factory, orders, lastCheckedAt: now, error: '' };
  const patch = { factory, factoryRef: orders.map(o => o.orderNo).filter(Boolean).join(', ') || doc.factoryRef || '', updatedAt: now };
  const docType = coll === 'salesOrders' ? 'salesOrder' : 'specialOrder';
  const to = posStatusOf(orders);
  if (to && (forward[doc.status] || []).includes(to)) {
    const note = orders.filter(o => o.orderNo).map(o => `${o.orderNo} ${o.status}`).join(', ');
    patch.status = to; patch.statusHistory = histOf(doc, to, 'Factory Manager', 'factory', note, now); patch.updateDue = true; patch.updateReason = '';
    await audit({ action: docType + '.status', docType, docId: doc.id, docNo: doc.docNo, actorUid: 'factory', actorName: 'Factory Manager', details: { from: doc.status, to, source: 'factory', note }, entityId: doc.entityId, storeId: doc.storeId, deviceId: 'factory' });
  }
  // the factory's date is the live expected date: the latest due date over the orders still being made
  const eta = factoryEta(orders);
  if (eta && eta !== doc.expectedAt && !['ready', 'outForDelivery', 'delivered', 'collected', 'cancelled'].includes(patch.status || doc.status)) {
    patch.expectedAt = eta;
    patch.edits = [...(doc.edits || []), { at: now, byUid: 'factory', byName: 'Factory Manager', reason: 'the factory moved the date', changes: [{ field: 'expected', before: doc.expectedAt || '', after: eta }] }].slice(-50);
    if (!patch.status) { patch.updateDue = true; patch.updateReason = 'eta'; }
    await audit({ action: docType + '.expected', docType, docId: doc.id, docNo: doc.docNo, actorUid: 'factory', actorName: 'Factory Manager', details: { before: doc.expectedAt || '', after: eta, source: 'factory' }, entityId: doc.entityId, storeId: doc.storeId, deviceId: 'factory' });
  }
  await patchDoc(coll, doc.id, patch);
  return { ...doc, ...patch };
}
// the factory's expected date for the whole order: the latest due date among the orders still on the floor (none → nothing to say)
export function factoryEta(orders) {
  const live = (orders || []).filter(o => !['cancelled', 'missing', 'ready', 'dispatched', 'invoiced'].includes(o.status) && /^\d{4}-\d{2}-\d{2}$/.test(o.dueDate || ''));
  return live.length ? live.map(o => o.dueDate).sort().at(-1) : '';
}
// the till called it off (all of it, or some lines): the factory orders cancelled, the document's factory block refreshed
export async function cancelAtFactory(ctx, coll, doc, orders, reason) {
  if (!doc.factory || !orders || !orders.length) return doc;
  try {
    const done = await cancelOrders(doc.factory.companyId, orders, reason, ctx.user.name);
    const all = await readOrders(doc.factory.companyId, doc.factory.orders);
    const factory = { ...doc.factory, orders: all, lastCheckedAt: nowIso(), error: '' };
    await patchDoc(coll, doc.id, { factory });
    await row(ctx, (coll === 'salesOrders' ? 'salesOrder' : 'specialOrder') + '.factoryCancel', coll, doc, { cancelled: done, kept: all.filter(o => !done.includes(o.id) && orders.some(x => x.id === o.id)).map(o => o.orderNo) });
    return { ...doc, factory };
  } catch (e) {
    console.error('factory cancel', e.message);
    const factory = { ...doc.factory, error: 'Could not cancel at the factory: ' + String(e.message).slice(0, 200) };
    await patchDoc(coll, doc.id, { factory }).catch(() => {});
    return { ...doc, factory };
  }
}
