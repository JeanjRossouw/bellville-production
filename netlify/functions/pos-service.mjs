// Retail POS — the customer service log: every follow-up and complaint, written down against the order with the
// date, the time and the person's own name. A complaint stays open until someone says how it was sorted out; any
// note can carry the day to follow up. The whole company's staff read it (Sales → Service), and the summary there
// shows what goes wrong most.
//
//   add     { kind, text, at?, how, reason, followUpOn, orderColl, orderId, customerName, phone, + where }   any member
//   resolve { noteId, resolution, + where }    any member: what was done; the note is closed
//   reopen  { noteId, + where }                any member
//   remove  { noteId, + where }                a manager: a mistake only (the record is there to learn from)
//   list    { months, + where }                any member: every open note of the company, and the last `months` months
//
// serviceNotes/<id>  { entityId, storeId, at (when it happened), ym (its month, to read by), kind, how, reason, text,
//                      orderColl, orderId, docNo, what, factory, customerId, customerName, phone,
//                      status ('open' | 'done' | ''), followUpOn, resolution, resolvedAt, resolvedByName, byUid, byName }
// Written and read here only (no database rule opens the collection), so nothing needs publishing.
//
// Env: FACTORY_SERVICE_ACCOUNT, POS_GROUP_ID (optional).
import { json, Reject, clean, randomId, nowIso, getDoc, createDoc, patchDoc, commit, query, serverStamp, bodyOf, audit, rank, withGroup } from './lib/pos.mjs';
import { whoAndWhere } from './lib/sale.mjs';

export const KINDS = ['followup', 'complaint', 'query', 'compliment'];
export const HOW = ['Call', 'WhatsApp', 'Email', 'In person', 'Other'];
export const REASONS = ['Late delivery', 'Damaged or faulty', 'Wrong item or size', 'Fabric or colour', 'Poor communication', 'Driver or delivery', 'Price or payment', 'Other'];
const ORDER_COLLS = ['specialOrders', 'salesOrders'];
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
// the month a moment falls in, by the shop's clock (South Africa)
export const monthOf = (iso) => new Date(Date.parse(iso) + 2 * 3600000).toISOString().slice(0, 7);
export const lastMonths = (n, from = nowIso()) => { const out = []; const d = new Date(Date.parse(from) + 2 * 3600000); let y = d.getUTCFullYear(), m = d.getUTCMonth(); for (let i = 0; i < n; i++) { out.push(y + '-' + String(m + 1).padStart(2, '0')); if (--m < 0) { m = 11; y--; } } return out; };

async function loadNote(ctx, id) {
  id = clean(id, 60);
  const n = await getDoc('serviceNotes', id);
  if (!n || n.entityId !== ctx.entityId) throw new Reject(404, 'No such note here.');
  return { ...n, id };
}
const row = (ctx, action, n, details) => audit({ action, docType: 'serviceNote', docId: n.id, docNo: n.docNo || '', actorUid: ctx.user.id, actorName: ctx.user.name, details, entityId: ctx.entityId, storeId: ctx.storeId, deviceId: ctx.deviceId });

const actions = {
  async add(event, b) {
    const ctx = await whoAndWhere(event, b, { noShift: true });
    const kind = KINDS.includes(b.kind) ? b.kind : '';
    if (!kind) throw new Reject(400, 'Choose what kind of note it is.');
    const text = clean(b.text, 2000);
    if (!text) throw new Reject(400, 'Write what was said.');
    const now = nowIso();
    const at = b.at && !isNaN(Date.parse(b.at)) ? new Date(Date.parse(b.at)).toISOString() : now;
    if (Date.parse(at) > Date.parse(now) + 5 * 60000) throw new Reject(400, 'That time is still to come: set when it happened.');
    // the order, when the note is about one: read here, so its number, client and items are the order's own
    let order = null;
    const orderColl = ORDER_COLLS.includes(b.orderColl) ? b.orderColl : '';
    if (b.orderId) {
      if (!orderColl) throw new Reject(400, 'Which kind of order is that?');
      order = await getDoc(orderColl, clean(b.orderId, 80));
      if (!order || order.entityId !== ctx.entityId) throw new Reject(404, 'No such order in this company.');
    }
    const cs = (order && order.customerSnapshot) || {};
    const customerName = clean(b.customerName, 120) || clean(cs.name, 120);
    if (!order && !customerName) throw new Reject(400, 'Pick the order, or type the client’s name.');
    const followUpOn = isDay(b.followUpOn) ? b.followUpOn : '';
    const id = randomId('sv_');
    const note = {
      at, ym: monthOf(at), kind, how: HOW.includes(b.how) ? b.how : '', reason: kind === 'complaint' ? (REASONS.includes(b.reason) ? b.reason : 'Other') : '', text,
      orderColl: order ? orderColl : '', orderId: order ? order.id : '', docNo: order ? String(order.docNo || '') : '',
      what: order ? (order.lines || []).filter(l => !l.delivery).slice(0, 4).map(l => `${l.qty} × ${l.name}`).join(', ').slice(0, 300) : '',
      factory: order && order.factory && order.factory.companyName ? String(order.factory.companyName).slice(0, 80) : '',
      customerId: order ? String(order.customerId || '') : '', customerName, phone: clean(b.phone, 30) || clean(cs.phone, 30),
      status: kind === 'complaint' || followUpOn ? 'open' : '', followUpOn, resolution: '', resolvedAt: '', resolvedByName: '',
      byUid: ctx.user.id, byName: ctx.user.name, ...serverStamp(ctx.entityId, order ? order.storeId || ctx.storeId : ctx.storeId, ctx.user.id, ctx.deviceId), updatedAt: now
    };
    await createDoc('serviceNotes', id, note);
    await row(ctx, 'service.add', { id, docNo: note.docNo }, { kind, reason: note.reason, followUpOn });
    return { ok: true, note: { id, ...note } };
  },

  async resolve(event, b) {
    const ctx = await whoAndWhere(event, b, { noShift: true });
    const n = await loadNote(ctx, b.noteId);
    const resolution = clean(b.resolution, 1000);
    if (!resolution) throw new Reject(400, 'Write a few words on what was done, so the next person knows.');
    if (n.status === 'done') return { ok: true, note: n, same: true };
    const now = nowIso();
    const patch = { status: 'done', resolution, resolvedAt: now, resolvedByName: ctx.user.name, updatedAt: now };
    await patchDoc('serviceNotes', n.id, patch);
    await row(ctx, 'service.resolve', n, { kind: n.kind });
    return { ok: true, note: { ...n, ...patch } };
  },

  async reopen(event, b) {
    const ctx = await whoAndWhere(event, b, { noShift: true });
    const n = await loadNote(ctx, b.noteId);
    if (n.status !== 'done') return { ok: true, note: n, same: true };
    const now = nowIso();
    const patch = { status: 'open', updatedAt: now };
    await patchDoc('serviceNotes', n.id, patch);
    await row(ctx, 'service.reopen', n, { kind: n.kind });
    return { ok: true, note: { ...n, ...patch } };
  },

  async remove(event, b) {
    const ctx = await whoAndWhere(event, b, { noShift: true });
    if (rank(ctx.user.role) < rank('manager')) throw new Reject(403, 'Only a manager deletes a service note: the record is there to learn from.');
    const n = await loadNote(ctx, b.noteId);
    await commit([{ delete: true, coll: 'serviceNotes', id: n.id }]);
    await row(ctx, 'service.remove', n, { kind: n.kind, text: String(n.text || '').slice(0, 200), byName: n.byName, at: n.at });
    return { ok: true, removed: n.id };
  },

  // every open note of the company (however old), and the last few months of all of them
  async list(event, b) {
    const ctx = await whoAndWhere(event, b, { noShift: true });
    const months = Math.min(13, Math.max(1, Number(b.months) || 3));
    const sets = await Promise.all([
      query('serviceNotes', [{ field: 'entityId', value: ctx.entityId }, { field: 'status', value: 'open' }], 1000),
      ...lastMonths(months).map(ym => query('serviceNotes', [{ field: 'entityId', value: ctx.entityId }, { field: 'ym', value: ym }], 2000))
    ]);
    const byId = new Map(); sets.flat().forEach(n => byId.set(n.id, n));
    const notes = [...byId.values()].sort((x, y) => String(y.at).localeCompare(String(x.at)));
    return { ok: true, notes, months };
  }
};

const handleRequest = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' }, body: '' };
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  try {
    const b = bodyOf(event);
    const fn = actions[b.action];
    if (!fn) return json(400, { error: 'Unknown action' });
    return json(200, await fn(event, b));
  } catch (e) {
    if (e instanceof Reject) return json(e.status, { error: e.message });
    console.error('pos-service failed:', e);
    return json(500, { error: 'Something went wrong on the server. Nothing was written; try again.' });
  }
};
export const handler = withGroup(handleRequest);
