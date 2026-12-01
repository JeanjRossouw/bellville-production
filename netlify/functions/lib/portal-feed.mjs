// The portal feed: the orders the till sent to a Production Manager portal (lib/portal-link.mjs) carried into the
// Production Manager, and what the factory did there carried back.
//
//   →  a relay order (companies/pm-<biz>/orders/pos-<order>-<line>) not yet on the portal becomes an order of that
//      business in the Production Manager, with the portal's supplier, once (a ledger keeps a deleted one from
//      coming back). No retail customer goes across: the order carries the till's number, the item, how many, the
//      date and the specification, and the store as the customer.
//   ←  started in the Production Manager → the relay order is in-production; done → ready; a new date → its due
//      date. The till reads those as it reads any factory (the order moves to in production, ready; the date moves).
//   →  cancelled at the till → the portal order is withdrawn (kept, with a note, if it was already built);
//      handed to the customer at the till → the portal order is delivered, and leaves the portal.
//
// The Production Manager keeps everything in one document, which its own screens also save whole. So it is read
// only when there is something to do (a new order, a cancellation, a handover) or, for the way back, every quarter
// of an hour; and it is written only if nobody wrote since it was read (read again and redone if somebody did).
import { getDoc, patchDoc, query } from './factory-firestore.mjs';
import { readDocMeta, writeDocIf } from './firestore.mjs';
import { PORTALS } from './portal-link.mjs';

const BACK_EVERY_MS = 14 * 60 * 1000;
const FULL_NO_SOONER_MS = process.env.PORTAL_FULL_MS !== undefined ? Number(process.env.PORTAL_FULL_MS) : 20 * 1000;   // "check the way back now" no sooner than this (the tests set 0)
const iso = () => new Date().toISOString();
const day = (s) => String(s || '').slice(0, 10);
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const addDays = (d, n) => { const x = new Date((isDay(d) ? d : day(iso())) + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const BOILER = /^(Sales order: tax invoice |Custom order |Deliver to the store)/;

// ----------------------------------------------------------- pure logic ----

// the portal's supplier in the Production Manager's lists: by its id (a rename there is followed), else one of the
// same name in any business, else added to this business
export function ensureSupplier(data, p) {
  const all = ['bellville', 'pinkfoot', 'repticube'];
  for (const b of all) { const m = (((data[b] || {}).manufacturers) || []).find(x => x && x.id === p.supplierId); if (m && m.name) return { name: m.name, added: false }; }
  for (const b of all) { const m = (((data[b] || {}).manufacturers) || []).find(x => x && String(x.name || '').trim().toLowerCase() === p.supplier.toLowerCase()); if (m) return { name: m.name, added: false }; }
  if (!data[p.biz]) data[p.biz] = { orders: [], products: {}, inventory: {}, staff: [] };
  if (!Array.isArray(data[p.biz].manufacturers)) data[p.biz].manufacturers = [];
  data[p.biz].manufacturers.push({ id: p.supplierId, name: p.supplier, email: '' });
  return { name: p.supplier, added: true };
}

// the Production Manager order for one relay order
export function portalOrder(fm, supplier, today) {
  const paid = isDay(fm.paidDate) ? fm.paidDate : today;
  const notes = [fm.orderNo ? 'Factory no. ' + fm.orderNo : '', ...String(fm.notes || '').split('\n').map(s => s.trim()).filter(s => s && !BOILER.test(s))].filter(Boolean).join(' · ');
  return {
    id: fm.id, invoice: String(fm.externalRef || fm.posDocNo || fm.orderNo || fm.id), customer: String(fm.customerName || 'Shop'), phone: '',
    product: String(fm.product || 'Item'), category: '', fabric: String(fm.fabric || ''), qty: Number(fm.qty) || 1,
    orderDate: paid, paidDate: paid, dueDate: isDay(fm.dueDate) ? fm.dueDate : addDays(paid, 7),
    status: 'pending', startDate: null, paymentStatus: 'paid', outstanding: 0, notes, address: '', area: '',
    builder: supplier, source: 'retailpos', posOrderNo: String(fm.orderNo || '')
  };
}

const ev = (fm, what, at) => [...(Array.isArray(fm.events) ? fm.events : []), { at, by: 'Production Manager', what }].slice(-100);
const note = (o, text, at) => { if (!Array.isArray(o.builderComments)) o.builderComments = []; o.builderComments.push({ by: 'Till', at, text }); };

// One portal's orders against the Production Manager's data. Mutates `data`; returns what changed there, the
// patches for the relay orders (applied only after the data is safely written) and a short log.
export function applyPortal(data, p, fmOrders, now = iso()) {
  const today = day(now);
  const log = [], patches = [];
  let changed = false;
  const sup = ensureSupplier(data, p);
  if (sup.added) { changed = true; log.push('supplier ' + sup.name + ' added'); }
  if (!data[p.biz]) { data[p.biz] = { orders: [], products: {}, inventory: {}, staff: [] }; changed = true; }
  if (!Array.isArray(data[p.biz].orders)) { data[p.biz].orders = []; changed = true; }
  const orders = data[p.biz].orders;
  if (!data.posPortalImported || typeof data.posPortalImported !== 'object') data.posPortalImported = {};
  const ledger = data.posPortalImported;
  const counts = { placed: 0, started: 0, ready: 0, reopened: 0, moved: 0, withdrawn: 0, delivered: 0, closed: 0 };

  for (const fm of fmOrders) {
    const patch = {};
    let o = orders.find(x => x && x.id === fm.id);
    const cancelled = fm.status === 'cancelled';

    // → not on the portal yet
    if (!fm.pmPlacedAt) {
      if (cancelled) continue;                                    // called off before it ever went: nothing to show
      if (!o && !ledger[fm.id]) { o = portalOrder(fm, sup.name, today); orders.push(o); changed = true; counts.placed++; log.push('placed ' + o.invoice + ' ' + o.product); }
      if (!ledger[fm.id]) { ledger[fm.id] = now; changed = true; }
      patch.pmPlacedAt = now; patch.pmOpen = true;
      patch.events = ev(fm, 'On the ' + sup.name + ' portal in the Production Manager', now);
      if (o && !isDay(fm.dueDate) && isDay(o.dueDate)) patch.dueDate = o.dueDate;
      patches.push({ id: fm.id, patch });
      continue;
    }
    // no longer followed, yet still to be made: looked at once more. There after all → followed again; deleted there on
    // purpose (the ledger knows it) → settled; in neither (the write was lost) → placed again, below
    if (!fm.pmOpen) {
      if (cancelled || fm.handedOverAt || fm.pmGoneAt || !['new', 'in-production'].includes(fm.status)) continue;
      if (o) { patches.push({ id: fm.id, patch: { pmOpen: true } }); continue; }
      if (ledger[fm.id]) { patches.push({ id: fm.id, patch: { pmGoneAt: now } }); continue; }
    }

    // → cancelled at the till: withdrawn, unless it was already built (then kept, with a note)
    if (cancelled) {
      if (o && !(o.builderDone || o.status === 'done' || o.status === 'delivered')) { orders.splice(orders.indexOf(o), 1); changed = true; counts.withdrawn++; log.push('withdrew ' + (o.invoice || o.id)); }
      else if (o && !o.posCancelledAt) { o.posCancelledAt = now; note(o, '⚠️ Cancelled at the till' + (fm.cancelReason ? ' (' + fm.cancelReason + ')' : '') + ' after it was built.', now); changed = true; }
      patches.push({ id: fm.id, patch: { pmOpen: false } }); counts.closed++;
      continue;
    }
    // not there and not in the ledger: it was never deleted there, the write was lost (a screen saved an older copy over it): placed again
    if (!o && !ledger[fm.id]) {
      o = portalOrder(fm, sup.name, today); orders.push(o); ledger[fm.id] = now; changed = true; counts.placed++; log.push('placed again ' + o.invoice + ' ' + o.product);
      patches.push({ id: fm.id, patch: { pmOpen: true, pmPlacedAt: now, events: ev(fm, 'Placed again on the ' + sup.name + ' portal (it had gone missing there)', now) } });
      continue;
    }
    // ← deleted in the Production Manager: nothing left to follow
    if (!o) { patches.push({ id: fm.id, patch: { pmOpen: false, pmGoneAt: now, events: ev(fm, 'Removed from the portal in the Production Manager', now) } }); counts.closed++; continue; }

    const done = !!o.builderDone || o.status === 'done' || o.status === 'delivered';
    const started = done || o.status === 'in-production' || !!o.startDate;
    // ← done → ready; started → in-production; put back into production → in-production again
    if (done && ['new', 'in-production'].includes(fm.status)) { patch.status = 'ready'; patch.readyAt = now; patch.pmReadyAt = now; patch.events = ev(fm, 'Marked done on the portal' + (o.builderDoneAt ? ' (' + o.builderDoneAt + ')' : ''), now); counts.ready++; }
    else if (!done && fm.status === 'ready' && fm.pmReadyAt) { patch.status = 'in-production'; patch.pmReadyAt = ''; patch.events = ev(fm, 'Put back into production on the portal', now); counts.reopened++; }
    else if (started && fm.status === 'new') { patch.status = 'in-production'; patch.events = ev(fm, 'Started on the portal', now); counts.started++; }
    // ← the factory's date
    if (isDay(o.dueDate) && o.dueDate !== fm.dueDate && !done) { patch.dueDate = o.dueDate; counts.moved++; }
    // → handed to the customer at the till: delivered, and off the portal
    if (fm.handedOverAt && o.status !== 'delivered') {
      o.status = 'delivered'; o.deliveredDate = day(fm.handedOverAt) || today; if (!o.builderReceivedAt) o.builderReceivedAt = o.deliveredDate;
      note(o, '✅ Handed to the customer at the till on ' + o.deliveredDate + '.', now);
      changed = true; counts.delivered++;
      if (['new', 'in-production'].includes(fm.status) && !patch.status) { patch.status = 'ready'; patch.readyAt = now; }
    }
    if (o.status === 'delivered') { patch.pmOpen = false; counts.closed++; }
    if (Object.keys(patch).length) patches.push({ id: fm.id, patch });
  }
  return { changed, patches, counts, log, supplier: sup.name };
}

// ----------------------------------------------------------- the sync ------

const defaultPm = { read: () => readDocMeta('production'), write: (data, meta) => writeDocIf('production', data, 'pos-portal-feed', meta) };

// every linked portal: what there is to carry, and the Production Manager read (and written) only when needed
export async function runPortalFeed({ full = false, pm = defaultPm } = {}) {
  const out = { ok: true, portals: 0, placed: 0, started: 0, ready: 0, reopened: 0, moved: 0, withdrawn: 0, delivered: 0, read: false, wrote: false };
  const work = [];
  for (const [cid, p] of Object.entries(PORTALS)) {
    const co = await getDoc('companies/' + cid);
    if (!co) continue;                                             // never linked
    out.portals++;
    const parent = 'companies/' + cid;
    const [fresh, open] = await Promise.all([query(parent, 'orders', { source: 'pos', status: 'new' }), query(parent, 'orders', { pmOpen: true })]);
    const byId = new Map(); [...fresh, ...open].forEach(o => byId.set(o.id, o));
    const fmOrders = [...byId.values()];
    const urgent = !co.pmSupplierAt || fmOrders.some(o => !o.pmPlacedAt && o.status !== 'cancelled' || o.pmOpen && (o.status === 'cancelled' || o.handedOverAt));
    const closedNew = fresh.some(o => o.pmPlacedAt && !o.pmOpen && !o.pmGoneAt && !o.handedOverAt);   // closed while still to be made: checked on the way back, in case the write was lost
    const last = Date.parse(co.pmBackAt || '') || 0;
    const backDue = (open.length > 0 || closedNew) && Date.now() - last > (full ? FULL_NO_SOONER_MS : BACK_EVERY_MS);
    if (urgent || backDue) work.push({ cid, p, fmOrders });
  }
  if (!work.length) return out;

  // read, apply, write if nobody wrote in between; a second go when somebody did
  let results = null;
  for (let attempt = 0; attempt < 3 && !results; attempt++) {
    const meta = await pm.read();
    out.read = true;
    const data = meta.data || {};
    // a document that is there but does not read as the Production Manager's data is never written over
    if (meta.exists && !['bellville', 'pinkfoot', 'repticube'].some(b => data[b] && Array.isArray(data[b].orders))) throw new Error('The Production Manager\'s data did not read as expected: nothing was written.');
    const done = work.map(w => ({ ...w, r: applyPortal(data, w.p, w.fmOrders) }));
    if (!done.some(d => d.r.changed)) { results = done; break; }
    if (await pm.write(data, meta)) { results = done; out.wrote = true; }
  }
  if (!results) throw new Error('The Production Manager was being saved by somebody else: tried three times. It will be tried again.');

  const now = iso();
  for (const { cid, r } of results) {
    for (const { id, patch } of r.patches) await patchDoc(`companies/${cid}/orders/${id}`, { ...patch, updatedAt: now, updatedBy: 'Production Manager' });
    await patchDoc('companies/' + cid, { pmBackAt: now, pmSupplierAt: now, pmSupplier: r.supplier });
    for (const k of ['placed', 'started', 'ready', 'reopened', 'moved', 'withdrawn', 'delivered']) out[k] += r.counts[k];
    if (r.log.length) console.log('portal feed ' + cid + ': ' + r.log.join('; '));
  }
  return out;
}
