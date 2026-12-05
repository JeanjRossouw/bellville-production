// Retail POS — special orders for made-to-order goods (pos/js/special-terms.js
// has the rules). Only this function writes specialOrders.
//
//   open      { orderId, customerId (required), lines [ sale lines + spec { model, size, fabric, colour, legs, notes, photo } ],
//               saleDiscountCents…, totals, deposit: [ tenders ] | [], signoff: { accepted, signedBy, signature }, expectedAt?, clientCreatedAt, + where }
//             → status 'quoted', or 'depositPaid' when the deposit meets the minimum
//   pay       { orderId, paymentId, tenders, clientCreatedAt, + where }     a deposit or the balance, at any till:
//             cash only at an open register; card with the approval code and last 4; EFT and QR recorded as
//             awaiting the bank (they do not count until a manager confirms them)
//   confirmPayment { paymentId, bankRef, approvalToken? }    a manager: the EFT/QR shows on the bank statement, it counts now
//   voidPayment    { paymentId, reason, approvalToken? }     a manager: the money never came; the order owes it again
//   status    { orderId, status: 'inProduction'|'ready', note, factoryRef?, expectedAt? }   a supervisor or higher at the till
//   update    { orderId, status?, how }                                     → the WhatsApp text for the status, logged
//   book      { orderId, kind: 'deliver'|'collect', date, slot, address, phone, note, driverName }
//   deliver   { orderId, saleId, signedBy, signature, note, + where }       made (ready) and balance nil: the tax invoice written as a sale
//             paid by the special order; the signed delivery note kept; status delivered or collected
//   dispatch  { orderId, driverId, saleId, + where }                    ready, paid, a delivery booked: the tax invoice written,
//             the order out for delivery with the driver (who marks it delivered on their own page)
//   drivers   { entityId } / driverSave { driverId?, name, phone, active, newLink? }   a manager: the drivers and their links
//   urgent    { orderId, urgent }                                      a supervisor: the red Urgent tag (orders from Shopify start urgent)
//   cancel    { orderId, kind, reason, feeCents, refunds: [ { method, amountCents, ref } ], approvalToken? }   a manager
//   quote     { quoteId, customerId?, lines [ sale lines + spec ], saleDiscount…, totals, validDays?, note, + where } → a numbered quotation
//   quoteCancel { quoteId, reason }                                         an open quote withdrawn
//   quoteRevise { quoteId, lines…, validDays?, note, + where }           an open quote changed: the cart priced afresh and saved over it as
//                                                                       the next revision (same number; the earlier total kept; valid again from today)
//   edit      { orderId, customer?, expectedAt?, note?, lines? [ { lineNo, colour, legs, notes } ], reason, approvalToken? }
//             an open order's details put right: the customer's contact details and address, the expected date and the note by anyone;
//             a line's colour, legs and notes by a supervisor while nothing has gone to the factory. The items, the model, size and
//             fabric (they set the price) and the money never change: that is a cancellation and a new order
//   (a sale or an order may carry quoteId and each line quoteId + quoteLine: the quoted price stands while the quote is open and valid)
//
// The factory (Factory Manager, the same Firebase project): once the deposit
// is paid the server writes the order into the linked factory company's own
// orders, with the store as the customer — no retail customer goes across —
// and reads the factory's status back. The factory never calls the POS.
//   factoryCompanies { entityId }                     the owner: the factory companies to link to
//   factoryLink      { entityId, companyId | '' }     the owner: link this company to a factory company (or unlink)
//   factorySend      { orderId }                      a supervisor: send an order whose deposit is paid to the factory (nothing goes by itself)
//   factorySync      { orderId }                      any member: read the factory's status now
//
// Env: FACTORY_SERVICE_ACCOUNT, POS_GROUP_ID (optional).
import { json, Reject, clean, randomId, nowIso, getDoc, query, patchDoc, createDoc, serverStamp, bodyOf, audit, requireMember, inEntity, withGroup, rank } from './lib/pos.mjs';
import { factoryCfg, listCompanies, companyNamed, noteHandover, onlyOf } from './lib/factory-link.mjs';
import { PORTALS, isPortal, portalChoices, ensurePortalCompany, pokePortal, portalConfigured, NOT_CONFIGURED } from './lib/portal-link.mjs';
import { completeOnline } from './lib/shopify-import.mjs';
import { ensureTrack, trackUrl } from './lib/track.mjs';
import { completeDelivery, newDriverLink, driverUrl, signatureOk } from './lib/delivery.mjs';
import { pushToFactory as pushBridge, syncFromFactory as syncBridge, cancelAtFactory } from './lib/factory-bridge.mjs';
import { whoAndWhere, prepareSale, prepareTenders, runSale, moneyNow, nextFromCounter, approved, int, specOf, specNote, markQuoteUsed, saDay, snapshotOf, sameSnapshot } from './lib/sale.mjs';
import { pctOf } from '../../pos/js/money.js';
import { specialSettings, signoffText, updateText, NEXT, STATUSES, SPEC_FIELDS, CANCEL_KINDS } from '../../pos/js/special-terms.js';

const REFUND_METHODS = ['cash', 'card', 'eft', 'storeCredit'];
const money = (c) => 'R ' + (c / 100).toFixed(2);
const idOk = (id) => /^[\w:.-]{8,80}$/.test(id);

async function loadOrder(ctx, id) {
  id = clean(id, 80);
  const so = await getDoc('specialOrders', id);
  if (!so || so.entityId !== ctx.entityId) throw new Reject(404, 'No such special order here.');
  return { ...so, id };
}
const payIds = (pays, firstId) => pays.map((p, i) => i === 0 && firstId ? firstId : randomId('pay_'));
const payRows = (ctx, so, pays, instalment, ids, stamp, now) => pays.map((p, i) => ({ create: true, coll: 'payments', id: ids[i], data: { docType: 'specialOrder', docId: so.id, docNo: so.docNo, instalment, registerId: ctx.registerId || '', shiftId: ctx.shiftId || '', ...p, ...stamp, serverReceivedAt: now } }));
// the order's own record of each payment (what the till shows): one entry per tender, with its status
const histRows = (ctx, pays, ids, n, now) => pays.map((p, i) => ({ n, at: now, amountCents: p.amountCents, methods: [p.method], ref: p.ref || '', storeId: ctx.storeId, byName: ctx.user.name, status: p.status === 'awaiting' ? 'awaiting' : 'paid', paymentId: ids[i] }));
const OWED = (so) => `${money(so.balanceCents)} is still owed on ${so.docNo}` + ((so.awaitingCents || 0) ? ` (${money(so.awaitingCents)} by EFT or QR is awaiting the bank: a manager confirms it first)` : '');
const auditRow = (ctx, action, so, details, approvers, stamp, now) => ({ create: true, coll: 'auditLog', id: randomId('au_'), data: { action, docType: 'specialOrder', docId: so.id, docNo: so.docNo, actorUid: ctx.user.id, actorName: ctx.user.name, overrideUid: [...approvers.keys()][0] || '', overrideName: [...approvers.values()][0] || '', details, ...stamp, serverReceivedAt: now } });
// the deposit on an order: up to its minimum where it has one (older orders); else what the shop took first (the
// amount typed when the order was opened, or its first payment): that is what stays if it is cancelled in production
const depositOf = (cur, paid) => cur.minDepositCents > 0 ? Math.min(paid, cur.minDepositCents) : cur.depositCents > 0 ? Math.min(cur.depositCents, paid) : paid;
const hist = (so, status, by, source, note, now) => [...(so.statusHistory || []), { status, at: now, byName: by, source, note: note || '' }].slice(-50);

// the tax invoice for a sales order: a sale paid by the order (its payments came in before), written once;
// patchOf(cur, now) is what the order becomes in the same write
async function invoiceOrder(ctx, so, saleId, patchOf, auditAction, auditMore = {}) {
  if (so.invoiceBy === 'shopify') {   // brought in from Shopify: the Shopify order is the tax invoice, the POS writes none
    const cur = await getDoc('specialOrders', so.id);
    if (!cur || cur.balanceCents > 0 || cur.status !== 'ready') throw new Reject(409, `Order ${so.docNo} is no longer ready to go out.`);
    const now = nowIso();
    const patch = { ...patchOf(cur, now), completedDocNo: 'Shopify ' + ((so.shopify || {}).name || '') };
    await patchDoc('specialOrders', so.id, patch);
    // the online order record: its held stock sold, the order fulfilled on Shopify (the customer is told)
    if (cur.onlineOrderId) { try { const r = await completeOnline(ctx.entityId, cur.onlineOrderId, ctx.user.name, 'handed over from ' + so.docNo); patch.online = r.fulfilled || ''; } catch (e) { console.error('online order not completed', e); } }
    await audit({ action: auditAction, docType: 'specialOrder', docId: so.id, docNo: so.docNo, actorUid: ctx.user.id, actorName: ctx.user.name, details: { status: patch.status, invoice: 'shopify', ...auditMore }, entityId: ctx.entityId, storeId: ctx.storeId, deviceId: ctx.deviceId });
    return { ok: true, order: { ...cur, ...patch, id: so.id }, sale: null };
  }
  if (!idOk(saleId)) throw new Reject(400, 'The sale has no id.');
  const body = {
    clientCreatedAt: nowIso(), customerId: so.customerId, specialOrderOf: so.docNo, note: 'Special order ' + so.docNo,
    lines: so.lines.map(l => ({ productId: l.productId, variantId: l.variantId, qty: l.qty, unitPriceCents: l.unitPriceCents, discountCents: l.discountCents, discountPct: l.discountPct, discountReason: l.discountReason, note: [l.note, ...specNote(l.spec)].filter(Boolean).join(' · ').slice(0, 200), custom: l.custom, name: l.name, vatClass: l.vatClass, spec: l.spec || null, mto: l.type === 'mto' || l.fulfilment === 'mto' })),
    saleDiscountCents: so.saleDiscountCents, saleDiscountPct: so.saleDiscountPct, saleDiscountReason: so.saleDiscountReason, tenders: []
  };
  const prep = await prepareSale(ctx, body, { trusted: 'Special order ' + so.docNo, prepaid: { method: 'specialOrder', docNo: so.docNo, amountCents: so.totalCents } });
  if (prep.total !== so.totalCents) throw new Reject(409, `The order's price (${money(so.totalCents)}) and the sale's (${money(prep.total)}) differ.`);
  const r = await runSale(ctx, body, { saleId, prep, more: async (tx) => {
    const cur = await getDoc('specialOrders', so.id, tx);
    if (!cur || cur.balanceCents > 0 || cur.status !== 'ready') throw new Reject(409, `Order ${so.docNo} is no longer ready to go out.`);
    const now = nowIso();
    const stamp = serverStamp(ctx.entityId, ctx.storeId, ctx.user.id, ctx.deviceId);
    const patch = { ...patchOf(cur, now), completedSaleId: saleId };
    return { writes: [{ update: true, coll: 'specialOrders', id: so.id, data: patch }, auditRow(ctx, auditAction, so, { saleId, status: patch.status, ...auditMore }, new Map(), stamp, now)], result: { order: { ...cur, ...patch, id: so.id } } };
  } });
  if (r.sale && r.sale.docNo) { await patchDoc('specialOrders', so.id, { completedDocNo: r.sale.docNo }); r.order.completedDocNo = r.sale.docNo; }
  return r;
}

// a payment awaiting the bank, confirmed (it counts from now) or voided (never came), by a manager or with one's PIN
async function bankPayment(event, b, confirm) {
  const ctx = await whoAndWhere(event, b, { noShift: true });
  const a = approved(ctx, b.approvalToken, 'specialOrder', 'manager', confirm ? 'Confirming a bank payment' : 'Marking a payment not received');
  const approvers = new Map(); if (!a.self) approvers.set(a.uid, a.name);
  const pay = await getDoc('payments', clean(b.paymentId, 80));
  if (!pay || pay.entityId !== ctx.entityId || pay.docType !== 'specialOrder') throw new Reject(404, 'No such payment here.');
  if (pay.status !== 'awaiting') throw new Reject(409, pay.status === 'void' ? 'That payment was marked not received.' : 'That payment is confirmed already.');
  const so = await loadOrder(ctx, pay.docId);
  const bankRef = clean(b.bankRef, 60), reason = clean(b.reason, 200);
  if (!confirm && !reason) throw new Reject(400, 'Why was it not received?');
  return runSale(ctx, {}, { more: async (tx) => {
    const cur = await getDoc('specialOrders', so.id, tx); const p = await getDoc('payments', pay.id, tx);
    if (!cur || !p || p.status !== 'awaiting') throw new Reject(409, 'That payment changed meanwhile: look again.');
    if (['delivered', 'collected', 'cancelled'].includes(cur.status)) throw new Reject(409, `Order ${so.docNo} is ${cur.status}.`);
    const now = nowIso();
    const stamp = serverStamp(ctx.entityId, ctx.storeId, ctx.user.id, ctx.deviceId);
    const awaiting = Math.max(0, (cur.awaitingCents || 0) - p.amountCents);
    const mark = confirm ? { status: 'paid', confirmedAt: now, confirmedBy: a.name, bankRef } : { status: 'void', voidedAt: now, voidedBy: a.name, voidReason: reason };
    const history = (cur.history || []).map(h => h.paymentId === pay.id ? { ...h, ...mark } : h);
    const patch = confirm
      ? { paidCents: cur.paidCents + p.amountCents, balanceCents: cur.balanceCents - p.amountCents, awaitingCents: awaiting, lastPaidAt: now, depositCents: depositOf(cur, cur.paidCents + p.amountCents), updatedAt: now, history }
      : { awaitingCents: awaiting, updatedAt: now, history };
    if (confirm && cur.status === 'quoted' && patch.paidCents >= cur.minDepositCents) { patch.status = 'depositPaid'; patch.statusHistory = hist(cur, 'depositPaid', a.name, 'till', 'bank payment confirmed', now); patch.updateDue = true; }
    const writes = [{ update: true, coll: 'specialOrders', id: so.id, data: patch },
      { update: true, coll: 'payments', id: pay.id, data: confirm ? { status: 'paid', confirmedAt: now, confirmedByUid: a.uid, confirmedByName: a.name, bankRef } : { status: 'void', voidedAt: now, voidedByUid: a.uid, voidedByName: a.name, voidReason: reason } },
      auditRow(ctx, confirm ? 'specialOrder.confirmPay' : 'specialOrder.voidPay', so, { paymentId: pay.id, amountCents: p.amountCents, method: p.method, ref: p.ref || '', bankRef, reason, balanceCents: patch.balanceCents != null ? patch.balanceCents : cur.balanceCents, status: patch.status || cur.status }, approvers, stamp, now)];
    return { writes, result: { order: { ...cur, ...patch, id: so.id }, payment: { ...p, ...mark, id: pay.id } } };
  } });
}

export const actions = {
  async open(event, b) {
    const ctx = await whoAndWhere(event, b);
    const ss = specialSettings(ctx.settings);
    const id = clean(b.orderId, 80);
    if (!idOk(id)) throw new Reject(400, 'The order has no id.');
    const had = await getDoc('specialOrders', id);
    if (had) return { ok: true, order: { ...had, id }, again: true };
    if (!b.customerId) throw new Reject(400, 'A special order needs the customer: add them to the sale first.');
    const inLines = Array.isArray(b.lines) ? b.lines : [];
    const prep = await prepareSale(ctx, b, { noTenders: true, order: true });   // no tax invoice yet: the address is asked at the hand-over
    const bad = prep.lines.find(l => l.type === 'stock' || l.type === 'voucher' || l.type === 'bundle');
    if (bad) throw new Reject(400, `${bad.name}: only made-to-order and non-stock items go on a special order; sell stock as a sale or a lay-by.`);
    if (!(prep.total > 0)) throw new Reject(400, 'The order comes to nothing.');
    prep.lines.forEach((l, i) => { l.spec = specOf(inLines[i] && inLines[i].spec); if (l.type === 'mto' && !l.spec.model) l.spec.model = l.name; if (l.fabricCharge) Object.assign(l.spec, l.fabricCharge); });
    const minDeposit = pctOf(prep.total, ss.minDepositPct);
    const customer = prep.customer;
    const dep = Array.isArray(b.deposit) && b.deposit.length ? moneyNow(ctx, b.deposit, prep.total, customer) : null;
    const sg = b.signoff || {};
    const signedBy = clean(sg.signedBy, 120);
    const signature = String(sg.signature || '').slice(0, 200000);
    if (signature && !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(signature)) throw new Reject(400, 'The signature is not a PNG.');
    const expectedAt = /^\d{4}-\d{2}-\d{2}$/.test(b.expectedAt || '') ? b.expectedAt : new Date(Date.parse(nowIso()) + ss.leadDays * 86400000).toISOString().slice(0, 10);
    const paid = dep ? dep.confirmed : 0, awaiting = dep ? dep.awaiting : 0;
    const status = paid >= minDeposit && paid > 0 ? 'depositPaid' : 'quoted';
    const depIds = dep ? payIds(dep.pays, '') : [];

    const r = await runSale(ctx, {}, { more: async (tx) => {
      const num = await nextFromCounter(tx, ctx, 'SO', ctx.entity.specialOrderPrefix || (ctx.entity.invoicePrefix + '-SO'));
      const now = nowIso();
      const stamp = serverStamp(ctx.entityId, ctx.storeId, ctx.user.id, ctx.deviceId);
      const so = {
        id, series: 'SO', seq: num.seq, docNo: num.docNo, registerId: ctx.registerId || '', shiftId: ctx.shiftId || '',
        customerId: customer.id, customerSnapshot: { name: customer.name, phone: customer.phone || '', email: customer.email || '', vatNo: customer.vatNo || '', address: customer.address || {} },
        lines: prep.lines, lineCount: prep.lines.length, subtotalCents: prep.gross, lineDiscountCents: prep.lineDisc, saleDiscountCents: prep.saleDisc, saleDiscountPct: Number(b.saleDiscountPct) || 0, saleDiscountReason: clean(b.saleDiscountReason, 120),
        totalCents: prep.total, vatCents: prep.vat, vatRateBp: prep.rateBp, vatRegistered: !!ctx.entity.vatRegistered,
        minDepositPct: ss.minDepositPct, minDepositCents: minDeposit, leadDays: ss.leadDays, depositCents: minDeposit > 0 ? Math.min(paid, minDeposit) : paid, paidCents: paid, balanceCents: prep.total - paid, awaitingCents: awaiting, paymentCount: dep ? 1 : 0, lastPaidAt: paid ? now : '',
        history: dep ? histRows(ctx, dep.pays, depIds, 0, now) : [],
        status, statusHistory: [{ status: 'quoted', at: now, byName: ctx.user.name, source: 'till', note: '' }, ...(status === 'depositPaid' ? [{ status: 'depositPaid', at: now, byName: ctx.user.name, source: 'till', note: '' }] : [])],
        updateDue: status === 'depositPaid', updates: [], factoryRef: clean(b.factoryRef, 60), expectedAt, openedAt: prep.when,
        delivery: null, deliveryNote: null, completedAt: '', completedSaleId: '', completedDocNo: '', cancelledAt: '', cancelKind: '', cancelReason: '', feeCents: 0, feeReason: '', refunds: [], refundedCents: 0,
        cashierUid: ctx.user.id, cashierName: ctx.user.name, approvers: [...prep.approvers].map(([uid, name]) => ({ uid, name })), note: clean(b.note, 300),
        ...stamp, serverReceivedAt: now, updatedAt: now
      };
      so.signoff = { text: signoffText(ctx.entity, so, ss.terms), acceptedAt: now, signedBy, signature, cashierUid: ctx.user.id, cashierName: ctx.user.name };
      const { id: _id, ...data } = so;
      const writes = [num.write, { create: true, coll: 'specialOrders', id, data }];
      if (dep) { writes.push(...payRows(ctx, so, dep.pays, 0, depIds, stamp, now)); if (dep.creditUsed) writes.push({ update: true, coll: 'customers', id: customer.id, data: { storeCreditCents: (customer.storeCreditCents || 0) - dep.creditUsed, updatedAt: now } }); }
      writes.push(auditRow(ctx, 'specialOrder.open', so, { totalCents: prep.total, depositCents: paid, awaitingCents: awaiting, status, lines: prep.lines.length }, prep.approvers, stamp, now));
      return { writes, result: { order: so, payments: dep ? dep.pays : [] } };
    } });
    if (b.quoteId && r && r.ok) await markQuoteUsed(ctx, b.quoteId, 'salesOrder', r.order.docNo);
    return r;    // it stays at the till until someone sends it to the factory (Send to factory on the order)
  },

  // a quotation: the cart priced by the server (fabric and discounts as on a sale), numbered, valid for some days.
  // Its prices stand when it is loaded into a sale or a sales order while it is open and valid.
  async quote(event, b) {
    const ctx = await whoAndWhere(event, b, { noShift: true });
    const id = clean(b.quoteId, 80);
    if (!idOk(id)) throw new Reject(400, 'The quote has no id.');
    const had = await getDoc('quotes', id);
    if (had) { if (had.entityId !== ctx.entityId) throw new Reject(403, 'Not your quote.'); return { ok: true, quote: { ...had, id }, again: true }; }
    const prep = await prepareSale(ctx, b, { noTenders: true, spec: true, quote: true });
    if (!(prep.total > 0)) throw new Reject(400, 'The quote comes to nothing.');
    const days = Math.min(90, Math.max(1, int(b.validDays) || int((ctx.settings.quotes || {}).validDays) || 14));
    const customer = prep.customer;
    const r = await runSale(ctx, {}, { more: async (tx) => {
      const num = await nextFromCounter(tx, ctx, 'QT', ctx.entity.quotePrefix || (ctx.entity.invoicePrefix + '-QT'));
      const now = nowIso();
      const stamp = serverStamp(ctx.entityId, ctx.storeId, ctx.user.id, ctx.deviceId);
      const q = {
        id, series: 'QT', seq: num.seq, docNo: num.docNo, customerId: customer ? customer.id : '',
        customerSnapshot: customer ? { name: customer.name, phone: customer.phone || '', email: customer.email || '', vatNo: customer.vatNo || '', address: customer.address || {} } : { name: clean(b.customerName, 120), phone: clean(b.customerPhone, 30), email: '', vatNo: '', address: {} },
        lines: prep.lines, lineCount: prep.lines.length, subtotalCents: prep.gross, lineDiscountCents: prep.lineDisc, saleDiscountCents: prep.saleDisc, saleDiscountPct: Number(b.saleDiscountPct) || 0, saleDiscountReason: clean(b.saleDiscountReason, 120),
        totalCents: prep.total, vatCents: prep.vat, vatRateBp: prep.rateBp, vatRegistered: !!ctx.entity.vatRegistered,
        validDays: days, validUntil: saDay(Date.parse(nowIso()) + days * 86400000), status: 'open', note: clean(b.note, 300), quotedAt: prep.when,
        cashierUid: ctx.user.id, cashierName: ctx.user.name, approvers: [...prep.approvers].map(([uid, name]) => ({ uid, name })), ...stamp, serverReceivedAt: now, updatedAt: now
      };
      const { id: _id, ...data } = q;
      const ar = auditRow(ctx, 'quote.create', q, { totalCents: q.totalCents, lines: q.lineCount, validUntil: q.validUntil }, prep.approvers, stamp, now); ar.data.docType = 'quote';
      return { writes: [num.write, { create: true, coll: 'quotes', id, data }, ar], result: { quote: q } };
    } });
    return r;
  },
  // a quote withdrawn: it no longer prices anything
  async quoteCancel(event, b) {
    const ctx = await whoAndWhere(event, b, { noShift: true });
    const id = clean(b.quoteId, 80), q = await getDoc('quotes', id);
    if (!q || q.entityId !== ctx.entityId) throw new Reject(404, 'No such quote here.');
    if (q.status !== 'open') throw new Reject(409, `Quote ${q.docNo} is already ${q.status}.`);
    const now = nowIso();
    await patchDoc('quotes', id, { status: 'cancelled', cancelledAt: now, cancelledBy: ctx.user.name, cancelReason: clean(b.reason, 200), updatedAt: now });
    await audit({ action: 'quote.cancel', docType: 'quote', docId: id, docNo: q.docNo, actorUid: ctx.user.id, actorName: ctx.user.name, details: { reason: clean(b.reason, 200) }, entityId: ctx.entityId, storeId: ctx.storeId || '', deviceId: ctx.deviceId || 'web' });
    return { ok: true, quote: { ...q, id, status: 'cancelled', cancelledAt: now, cancelledBy: ctx.user.name } };
  },

  // an open quote changed: the cart (loaded from the quote and altered) priced afresh by the server and saved over the
  // quote as its next revision. The number stays; the earlier revision's total and lines are kept; it is valid again
  // from today; an online acceptance of the earlier revision no longer stands. A used or cancelled quote cannot change.
  async quoteRevise(event, b) {
    const ctx = await whoAndWhere(event, b, { noShift: true });
    const id = clean(b.quoteId, 80), had = await getDoc('quotes', id);
    if (!had || had.entityId !== ctx.entityId) throw new Reject(404, 'No such quote here.');
    if (had.status !== 'open') throw new Reject(409, `Quote ${had.docNo} is ${had.status}: it cannot change. Make a new quote.`);
    const prep = await prepareSale(ctx, { ...b, quoteId: id }, { noTenders: true, spec: true, quote: true });
    if (!(prep.total > 0)) throw new Reject(400, 'The quote comes to nothing.');
    const days = Math.min(90, Math.max(1, int(b.validDays) || int(had.validDays) || int((ctx.settings.quotes || {}).validDays) || 14));
    const customer = prep.customer;
    const now = nowIso();
    const revision = (had.revision || 1) + 1;
    const kept = { revision: had.revision || 1, at: had.revisedAt || had.quotedAt || had.createdAt || '', byName: had.revisedBy || had.cashierName || '', totalCents: had.totalCents, validUntil: had.validUntil || '',
      lines: (had.lines || []).map(l => ({ lineNo: l.lineNo, name: l.name, qty: l.qty, unitPriceCents: l.unitPriceCents, netCents: l.netCents != null ? l.netCents : l.lineTotalCents || 0, fabric: (l.spec && l.spec.fabric) || '' })) };
    const patch = {
      customerId: customer ? customer.id : had.customerId || '',
      customerSnapshot: customer ? { name: customer.name, phone: customer.phone || '', email: customer.email || '', vatNo: customer.vatNo || '', address: customer.address || {} } : (clean(b.customerName, 120) ? { name: clean(b.customerName, 120), phone: clean(b.customerPhone, 30), email: '', vatNo: '', address: {} } : had.customerSnapshot || { name: '', phone: '', email: '', vatNo: '', address: {} }),
      lines: prep.lines, lineCount: prep.lines.length, subtotalCents: prep.gross, lineDiscountCents: prep.lineDisc, saleDiscountCents: prep.saleDisc, saleDiscountPct: Number(b.saleDiscountPct) || 0, saleDiscountReason: clean(b.saleDiscountReason, 120),
      totalCents: prep.total, vatCents: prep.vat, vatRateBp: prep.rateBp, vatRegistered: !!ctx.entity.vatRegistered,
      validDays: days, validUntil: saDay(Date.parse(nowIso()) + days * 86400000), note: clean(b.note, 300),
      revision, revisedAt: now, revisedBy: ctx.user.name, revisions: [...(had.revisions || []), kept].slice(-20), accepted: null,
      approvers: [...prep.approvers].map(([uid, name]) => ({ uid, name })), updatedAt: now
    };
    await patchDoc('quotes', id, patch);
    await audit({ action: 'quote.revise', docType: 'quote', docId: id, docNo: had.docNo, actorUid: ctx.user.id, actorName: ctx.user.name, overrideUid: [...prep.approvers.keys()][0] || '', overrideName: [...prep.approvers.values()][0] || '',
      details: { revision, totalCents: prep.total, wasCents: had.totalCents, lines: prep.lines.length, validUntil: patch.validUntil }, entityId: ctx.entityId, storeId: ctx.storeId || '', deviceId: ctx.deviceId || 'web' });
    return { ok: true, quote: { ...had, ...patch, id } };
  },

  // an open order's details put right. The customer's contact details and address, the expected date and the note:
  // anyone at the till. A line's colour, legs and notes: a supervisor (or a PIN), only while nothing has gone to the
  // factory, and the signed-off text stays as signed with the amendment under it. The items, the model, size and
  // fabric, the price and the money never change here: that is a cancellation and a new order.
  async edit(event, b) {
    const ctx = await whoAndWhere(event, b, { noShift: true });
    const so = await loadOrder(ctx, b.orderId);
    if (!['quoted', 'depositPaid', 'inProduction', 'ready'].includes(so.status)) throw new Reject(409, `Order ${so.docNo} is ${so.status}: it cannot change.`);
    const changes = [], patch = {};
    if (b.customer) {
      const next = snapshotOf(b.customer);
      if (!next.name) throw new Reject(400, 'The customer needs a name.');
      if (!sameSnapshot(so.customerSnapshot, next)) { patch.customerSnapshot = next; changes.push({ field: 'customer', before: [(so.customerSnapshot || {}).name, (so.customerSnapshot || {}).phone, (so.customerSnapshot || {}).email].filter(Boolean).join(' · '), after: [next.name, next.phone, next.email].filter(Boolean).join(' · ') }); }
    }
    if (b.expectedAt != null && b.expectedAt !== '') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(b.expectedAt)) throw new Reject(400, 'The expected date is not a date.');
      if (b.expectedAt !== so.expectedAt) { patch.expectedAt = b.expectedAt; changes.push({ field: 'expected', before: so.expectedAt || '', after: b.expectedAt }); }
    }
    if (b.note != null) { const n = clean(b.note, 300); if (n !== (so.note || '')) { patch.note = n; changes.push({ field: 'note', before: so.note || '', after: n }); } }
    const specs = Array.isArray(b.lines) ? b.lines : [];
    const lineChanges = [];
    let by = null;
    if (specs.length) {
      const lines = so.lines.map(l => ({ ...l, spec: { ...(l.spec || {}) } }));
      for (const s of specs) {
        const l = lines.find(x => x.lineNo === int(s.lineNo));
        if (!l) throw new Reject(400, `No line ${s.lineNo} on the order.`);
        for (const k of ['colour', 'legs', 'notes']) {
          if (s[k] == null) continue;
          const v = clean(s[k], k === 'notes' ? 500 : 80);
          if (v !== (l.spec[k] || '')) { lineChanges.push({ field: l.name + ': ' + k, before: l.spec[k] || '', after: v }); l.spec[k] = v; }
        }
      }
      if (lineChanges.length) {
        const atFactory = !!(so.factory && (so.factory.orders || []).length);
        if (atFactory || !['quoted', 'depositPaid'].includes(so.status)) throw new Reject(409, `Order ${so.docNo} is ${atFactory ? 'at the factory' : 'being made'}: the specification cannot change now. Cancel it and open a new order.`);
        by = approved(ctx, b.approvalToken, 'specialOrder', 'supervisor', 'Changing a signed-off specification');
        patch.lines = lines;
        changes.push(...lineChanges);
      }
    }
    if (!changes.length) throw new Reject(400, 'Nothing changed.');
    const now = nowIso();
    const reason = clean(b.reason, 200);
    patch.edits = [...(so.edits || []), { at: now, byUid: ctx.user.id, byName: ctx.user.name, reason, changes }].slice(-30);
    if (lineChanges.length) patch.signoff = { ...(so.signoff || {}), amendments: [...((so.signoff || {}).amendments || []), { at: now, byName: by.name, reason, changes: lineChanges }].slice(-20) };
    patch.updatedAt = now;
    await patchDoc('specialOrders', so.id, patch);
    await audit({ action: 'specialOrder.edit', docType: 'specialOrder', docId: so.id, docNo: so.docNo, actorUid: ctx.user.id, actorName: ctx.user.name, overrideUid: by && !by.self ? by.uid : '', overrideName: by && !by.self ? by.name : '', details: { reason, changes }, entityId: ctx.entityId, storeId: ctx.storeId || '', deviceId: ctx.deviceId || 'web' });
    return { ok: true, order: { ...so, ...patch } };
  },

  async pay(event, b) {
    const ctx = await whoAndWhere(event, b);
    const so = await loadOrder(ctx, b.orderId);
    if (!['quoted', 'depositPaid', 'inProduction', 'ready'].includes(so.status)) throw new Reject(409, `Order ${so.docNo} is ${so.status}.`);
    const payId = clean(b.paymentId, 80);
    if (!idOk(payId)) throw new Reject(400, 'The payment has no id.');
    const had = await getDoc('payments', payId);
    if (had && (had.entityId !== ctx.entityId || had.docId !== so.id)) throw new Reject(403, 'That payment id belongs elsewhere.');
    if (had) return { ok: true, order: so, payments: [had], again: true };
    const customer = so.customerId ? await getDoc('customers', so.customerId) : null;
    const t = moneyNow(ctx, b.tenders, so.balanceCents, customer);
    const r = await runSale(ctx, {}, { more: async (tx) => {
      const cur = await getDoc('specialOrders', so.id, tx);
      if (!cur || !['quoted', 'depositPaid', 'inProduction', 'ready'].includes(cur.status)) throw new Reject(409, `Order ${so.docNo} is no longer open.`);
      const open = cur.balanceCents - (cur.awaitingCents || 0);   // what is neither paid nor awaiting the bank
      if (t.paid > open) throw new Reject(400, `Only ${money(open)} is still owed` + ((cur.awaitingCents || 0) ? ` (${money(cur.awaitingCents)} is awaiting the bank)` : '') + '.');
      const now = nowIso();
      const stamp = serverStamp(ctx.entityId, ctx.storeId, ctx.user.id, ctx.deviceId);
      const n = cur.paymentCount || 0;
      const ids = payIds(t.pays, payId);
      const paid = cur.paidCents + t.confirmed;
      const patch = { paidCents: paid, balanceCents: cur.balanceCents - t.confirmed, awaitingCents: (cur.awaitingCents || 0) + t.awaiting, paymentCount: n + 1, lastPaidAt: t.confirmed ? now : cur.lastPaidAt || '', updatedAt: now, depositCents: depositOf(cur, paid), history: [...(cur.history || []), ...histRows(ctx, t.pays, ids, n, now)].slice(-100) };
      // the deposit reached: the order can go to the factory when someone sends it
      if (cur.status === 'quoted' && t.confirmed && paid >= cur.minDepositCents) { patch.status = 'depositPaid'; patch.statusHistory = hist(cur, 'depositPaid', ctx.user.name, 'till', '', now); patch.updateDue = true; }
      const writes = [{ update: true, coll: 'specialOrders', id: so.id, data: patch }];
      writes.push(...payRows(ctx, so, t.pays, n, ids, stamp, now));
      if (t.creditUsed) writes.push({ update: true, coll: 'customers', id: customer.id, data: { storeCreditCents: (customer.storeCreditCents || 0) - t.creditUsed, updatedAt: now } });
      writes.push(auditRow(ctx, 'specialOrder.pay', so, { amountCents: t.paid, awaitingCents: t.awaiting, instalment: n, methods: t.pays.map(p => p.method), balanceCents: patch.balanceCents, status: patch.status || cur.status }, new Map(), stamp, now));
      return { writes, result: { order: { ...cur, ...patch, id: so.id }, payments: t.pays, instalment: n, paidAt: now, awaitingCents: t.awaiting, sent: !!patch.status } };
    } });
    delete r.sent;
    return r;
  },

  // the EFT or QR shows on the bank statement: a manager confirms it, and only now does it count as paid
  async confirmPayment(event, b) { return bankPayment(event, b, true); },
  // the money never came: a manager marks it not received; the order owes that amount again
  async voidPayment(event, b) { return bankPayment(event, b, false); },

  // the till moves it along (a supervisor or higher), when the factory does not call
  async status(event, b) {
    const ctx = await whoAndWhere(event, b, { noShift: true });
    approved(ctx, b.approvalToken, 'specialOrder', 'supervisor', 'Changing an order’s status');
    const so = await loadOrder(ctx, b.orderId);
    return setStatus(so, b, { byName: ctx.user.name, source: 'till', ctx });
  },

  // the WhatsApp message for the order's status (or a chosen one), logged on the order
  async update(event, b) {
    const ctx = await whoAndWhere(event, b, { noShift: true });
    const so = await loadOrder(ctx, b.orderId);
    const status = STATUSES.includes(b.status) || b.status === 'booked' ? b.status : so.status;
    const how = ['whatsapp', 'phone', 'email'].includes(b.how) ? b.how : 'whatsapp';
    const link = trackUrl(event, await ensureTrack('order', so));
    const text = updateText(ctx.entity, ctx.store, so, status) + '\n\nYour order, any time: ' + link;
    const now = nowIso();
    const entry = { at: now, status, how, byName: ctx.user.name };
    await patchDoc('specialOrders', so.id, { updates: [...(so.updates || []), entry].slice(-50), updateDue: false, updateReason: '', notifyError: '', notifyTries: 0, lastUpdateAt: now, updatedAt: now });
    await audit({ action: 'specialOrder.update', docType: 'specialOrder', docId: so.id, docNo: so.docNo, actorUid: ctx.user.id, actorName: ctx.user.name, details: { status, how }, entityId: ctx.entityId, storeId: ctx.storeId, deviceId: ctx.deviceId });
    return { ok: true, text, link, status, how, phone: so.customerSnapshot.phone || '', email: so.customerSnapshot.email || '', update: entry };
  },

  // marked urgent (or not): a red tag, listed first (a supervisor or higher)
  async urgent(event, b) {
    const ctx = await whoAndWhere(event, b, { noShift: true });
    if (rank(ctx.user.role) < rank('supervisor')) throw new Reject(403, 'A supervisor or higher marks an order urgent.');
    const so = await loadOrder(ctx, b.orderId);
    const now = nowIso(), urgent = !!b.urgent;
    await patchDoc('specialOrders', so.id, { urgent, updatedAt: now });
    await audit({ action: 'specialOrder.urgent', docType: 'specialOrder', docId: so.id, docNo: so.docNo, actorUid: ctx.user.id, actorName: ctx.user.name, details: { urgent }, entityId: ctx.entityId, storeId: ctx.storeId, deviceId: ctx.deviceId });
    return { ok: true, order: { ...so, urgent, updatedAt: now } };
  },

  // the client's private page for an order or a quotation: the link, and a message to send it with
  async trackLink(event, b) {
    const ctx = await whoAndWhere(event, b, { noShift: true });
    const kind = b.kind === 'quote' ? 'quote' : 'order';
    const id = clean(b.id, 80);
    const doc = kind === 'order' ? await loadOrder(ctx, id) : await getDoc('quotes', id);
    if (!doc || doc.entityId !== ctx.entityId) throw new Reject(404, kind === 'order' ? 'No such sales order here.' : 'No such quote here.');
    const link = trackUrl(event, await ensureTrack(kind, { ...doc, id }));
    const c = doc.customerSnapshot || {}, first = String(c.name || '').split(' ')[0], co = ctx.entity.tradingName || ctx.entity.legalName;
    const text = kind === 'quote'
      ? `Hi${first ? ' ' + first : ''}, ${co} here: your quotation ${doc.docNo} for ${money(doc.totalCents)}, valid until ${doc.validUntil}. See it, and accept and sign it, here: ${link}`
      : `Hi${first ? ' ' + first : ''}, ${co} here: follow your order ${doc.docNo} any time (where it is, the dates, what is paid) here: ${link}`;
    return { ok: true, link, text, phone: c.phone || '' };
  },

  // delivery or collection booked
  async book(event, b) {
    const ctx = await whoAndWhere(event, b, { noShift: true });
    const so = await loadOrder(ctx, b.orderId);
    if (['delivered', 'collected', 'cancelled'].includes(so.status)) throw new Reject(409, `Order ${so.docNo} is ${so.status}.`);
    const kind = b.kind === 'collect' ? 'collect' : 'deliver';
    const date = clean(b.date, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Reject(400, 'Which day?');
    const a = b.address || {};
    const address = kind === 'deliver' ? { line1: clean(a.line1, 120), line2: clean(a.line2, 120), city: clean(a.city, 80), code: clean(a.code, 12) } : null;
    if (kind === 'deliver' && !(address.line1 || address.city)) throw new Reject(400, 'A delivery needs an address.');
    const now = nowIso();
    const delivery = { kind, date, slot: clean(b.slot, 40), address, phone: clean(b.phone, 30) || so.customerSnapshot.phone || '', note: clean(b.note, 300), driverName: clean(b.driverName, 80), bookedAt: now, bookedBy: ctx.user.name, confirmed: true, requested: !!(so.delivery && so.delivery.requested) };
    if (so.status === 'outForDelivery' && so.delivery) Object.assign(delivery, { driverId: so.delivery.driverId, driverName: so.delivery.driverName, driverPhone: so.delivery.driverPhone || '', dispatchedAt: so.delivery.dispatchedAt, onTheWayAt: '', issue: null });
    await patchDoc('specialOrders', so.id, { delivery, updateDue: true, updatedAt: now });
    await audit({ action: 'specialOrder.book', docType: 'specialOrder', docId: so.id, docNo: so.docNo, actorUid: ctx.user.id, actorName: ctx.user.name, details: { kind, date }, entityId: ctx.entityId, storeId: ctx.storeId, deviceId: ctx.deviceId });
    return { ok: true, order: { ...so, delivery, updateDue: true }, delivery };
  },

  // handed over: the tax invoice written as a sale paid by the order; the signed note kept.
  // An order already out for delivery (invoiced at dispatch) is only marked delivered here.
  async deliver(event, b) {
    const ctx = await whoAndWhere(event, b);
    const so = await loadOrder(ctx, b.orderId);
    if (['delivered', 'collected'].includes(so.status) && so.completedSaleId) { const sale = await getDoc('sales', so.completedSaleId); return { ok: true, again: true, order: so, sale: sale ? { ...sale, id: so.completedSaleId } : null, lines: await query('saleLines', [{ field: 'saleId', value: so.completedSaleId }], 500, { field: 'lineNo' }), payments: [] }; }
    const signedBy = clean(b.signedBy, 120);
    const signature = String(b.signature || '').slice(0, 200000);
    if (!signatureOk(signature)) throw new Reject(400, 'The signature is not a PNG.');
    if (so.status === 'outForDelivery') {
      const order = await completeDelivery(so, { byName: ctx.user.name, byUid: ctx.user.id, source: 'till', signedBy, signature, note: clean(b.note, 300), deviceId: ctx.deviceId });
      return { ok: true, order, sale: null };
    }
    if (['inProduction', 'depositPaid'].includes(so.status)) throw new Reject(409, `${so.docNo} is not ready yet: once it is made, mark it Ready, then hand it over (the tax invoice is written then).`);
    if (so.status !== 'ready') throw new Reject(409, `Order ${so.docNo} is ${so.status}.`);
    if (so.balanceCents > 0) throw new Reject(400, OWED(so) + ': take the balance first.');
    const kind = (so.delivery && so.delivery.kind) || (b.kind === 'collect' ? 'collect' : 'deliver');
    const r = await invoiceOrder(ctx, so, clean(b.saleId, 80), (cur, now) => {
      const status = kind === 'collect' ? 'collected' : 'delivered';
      return { status, statusHistory: hist(cur, status, ctx.user.name, 'till', clean(b.note, 200), now), updateDue: true, completedAt: now, completedByUid: ctx.user.id, completedByName: ctx.user.name, deliveryNote: { signedBy, signature, at: now, byName: ctx.user.name, note: clean(b.note, 300), kind }, updatedAt: now };
    }, 'specialOrder.deliver', { signed: !!signature });
    if (so.factory && so.factory.orders && so.factory.orders.length) await noteHandover(so.factory.companyId, so.factory.orders, `${kind === 'collect' ? 'Collected by' : 'Delivered to'} the customer from the ${ctx.store.name} store on ${nowIso().slice(0, 10)} (${so.docNo}, invoice ${r.sale ? r.sale.docNo : ''})`).catch(() => {});
    return r;
  },

  // given to the driver: the tax invoice written now (paid by the order), the order out for delivery
  async dispatch(event, b) {
    const ctx = await whoAndWhere(event, b);
    const so = await loadOrder(ctx, b.orderId);
    const drv = await getDoc('drivers', clean(b.driverId, 80));
    if (!drv || drv.entityId !== ctx.entityId || drv.active === false) throw new Reject(400, 'Pick one of your drivers.');
    if (so.status === 'outForDelivery') {   // already invoiced: another driver, or the same again after a problem
      const now = nowIso();
      const patch = { delivery: { ...(so.delivery || {}), driverId: drv.id, driverName: drv.name, driverPhone: drv.phone || '', dispatchedAt: now, onTheWayAt: '', issue: null }, updatedAt: now };
      await patchDoc('specialOrders', so.id, patch);
      await audit({ action: 'specialOrder.redispatch', docType: 'specialOrder', docId: so.id, docNo: so.docNo, actorUid: ctx.user.id, actorName: ctx.user.name, details: { driverId: drv.id }, entityId: ctx.entityId, storeId: ctx.storeId, deviceId: ctx.deviceId });
      return { ok: true, again: true, order: { ...so, ...patch } };
    }
    if (['inProduction', 'depositPaid', 'quoted'].includes(so.status)) throw new Reject(409, `${so.docNo} is not ready yet: mark it Ready once it is made.`);
    if (so.status !== 'ready') throw new Reject(409, `Order ${so.docNo} is ${so.status}.`);
    if (so.balanceCents > 0) throw new Reject(400, OWED(so) + ': it goes out once it is paid in full.');
    if (!so.delivery || so.delivery.kind !== 'deliver') throw new Reject(400, `Book the delivery of ${so.docNo} first (the day, the slot and the address).`);
    const r = await invoiceOrder(ctx, so, clean(b.saleId, 80), (cur, now) => ({
      status: 'outForDelivery', statusHistory: hist(cur, 'outForDelivery', ctx.user.name, 'till', 'with ' + drv.name, now), updateDue: true,
      delivery: { ...(cur.delivery || {}), driverId: drv.id, driverName: drv.name, driverPhone: drv.phone || '', dispatchedAt: now, confirmed: true, issue: null }, updatedAt: now
    }), 'specialOrder.dispatch', { driverId: drv.id });
    return r;
  },

  // the drivers of a company: names, phones, their private links (a manager)
  async drivers(event, b) {
    const ctx = await whoAndWhere(event, b, { noShift: true });
    const list = await query('drivers', [{ field: 'entityId', value: ctx.entityId }], 200);
    const mgr = rank(ctx.user.role) >= rank('manager');
    return { ok: true, drivers: list.map(d => ({ id: d.id, name: d.name, phone: d.phone || '', active: d.active !== false, link: mgr && d.linkToken ? driverUrl(event, d.linkToken) : '' })).sort((a, c) => a.name.localeCompare(c.name)) };
  },
  async driverSave(event, b) {
    const ctx = await whoAndWhere(event, b, { noShift: true });
    if (rank(ctx.user.role) < rank('manager')) throw new Reject(403, 'Only a manager adds or changes drivers.');
    const name = clean(b.name, 80);
    if (!name) throw new Reject(400, 'The driver’s name.');
    const now = nowIso();
    let drv = b.driverId ? await getDoc('drivers', clean(b.driverId, 80)) : null;
    if (b.driverId && (!drv || drv.entityId !== ctx.entityId)) throw new Reject(404, 'No such driver.');
    const data = { name, phone: clean(b.phone, 30), active: b.active !== false, updatedAt: now, updatedBy: ctx.user.id };
    if (drv) { await patchDoc('drivers', drv.id, data); drv = { ...drv, ...data }; }
    else { const id = randomId('drv_'); drv = { id, entityId: ctx.entityId, storeId: '', ...data, ...serverStamp(ctx.entityId, '', ctx.user.id, ctx.deviceId) }; const { id: _i, ...doc } = drv; await createDoc('drivers', id, doc); }
    let link = '';
    if (!drv.linkToken || b.newLink) { drv.linkToken = await newDriverLink(drv); }
    link = driverUrl(event, drv.linkToken);
    await audit({ action: b.driverId ? 'driver.update' : 'driver.create', docType: 'driver', docId: drv.id, actorUid: ctx.user.id, actorName: ctx.user.name, details: { name, active: data.active, newLink: !!b.newLink }, entityId: ctx.entityId, storeId: '', deviceId: ctx.deviceId });
    const co = ctx.entity.tradingName || ctx.entity.legalName;
    return { ok: true, driver: { id: drv.id, name, phone: data.phone, active: data.active, link }, text: `Hi ${name.split(' ')[0]}, ${co} here: your deliveries are on this page (keep it, it is yours alone): ${link}` };
  },

  // cancelled by a manager: the fee the manager sets (the deposit once production started), the rest refunded
  async cancel(event, b) {
    const ctx = await whoAndWhere(event, b);
    const so = await loadOrder(ctx, b.orderId);
    if (so.source === 'shopify' && Array.isArray(b.refunds) && b.refunds.some(r => r && Number(r.amountCents) > 0)) throw new Reject(400, `${so.docNo} was paid on Shopify (${(so.shopify || {}).name || ''}): refund it there; cancel it here with no refund.`);
    if (!['quoted', 'depositPaid', 'inProduction', 'ready'].includes(so.status)) throw new Reject(409, `Order ${so.docNo} is ${so.status}.`);
    const approvers = new Map();
    const a = approved(ctx, b.approvalToken, 'specialOrder', 'manager', 'Cancelling a special order');
    if (!a.self) approvers.set(a.uid, a.name);
    const kind = CANCEL_KINDS.some(k => k[0] === b.kind) ? b.kind : 'customer';
    const started = ['inProduction', 'ready'].includes(so.status);
    let fee = int(b.feeCents); if (!(fee >= 0)) fee = kind === 'customer' && started ? Math.min(so.depositCents, so.paidCents) : 0;
    if (fee > so.paidCents) throw new Reject(400, 'The fee cannot be more than was paid.');
    if (kind === 'store' && fee) throw new Reject(400, 'No fee when we cannot make it.');
    if (fee && !started && kind === 'customer') throw new Reject(400, 'No fee before production starts.');
    const refundDue = so.paidCents - fee;
    const refunds = (Array.isArray(b.refunds) ? b.refunds : []).map(r => ({ method: clean(r.method, 20), amountCents: int(r.amountCents), ref: clean(r.ref, 60) }));
    for (const r of refunds) { if (!REFUND_METHODS.includes(r.method)) throw new Reject(400, `${r.method || 'That'} is not a refund method.`); if (!(r.amountCents > 0)) throw new Reject(400, 'A refund must be more than nothing.'); }
    const refunded = refunds.reduce((n, r) => n + r.amountCents, 0);
    if (refunded !== refundDue) throw new Reject(400, `The refunds (${money(refunded)}) must equal what is owed back: ${money(refundDue)} (paid ${money(so.paidCents)} less the fee ${money(fee)}).`);
    const customer = so.customerId ? await getDoc('customers', so.customerId) : null;
    const credit = refunds.filter(r => r.method === 'storeCredit').reduce((n, r) => n + r.amountCents, 0);
    if (credit && !customer) throw new Reject(400, 'Store credit needs the customer.');
    // payments still awaiting the bank never counted: they are closed as not received with the order
    const awaitingPays = await query('payments', [{ field: 'docType', value: 'specialOrder' }, { field: 'docId', value: so.id }, { field: 'status', value: 'awaiting' }], 50);
    const r = await runSale(ctx, {}, { more: async (tx) => {
      const cur = await getDoc('specialOrders', so.id, tx);
      if (!cur || cur.paidCents !== so.paidCents || ['delivered', 'collected', 'cancelled'].includes(cur.status)) throw new Reject(409, `Order ${so.docNo} changed meanwhile: look again.`);
      const now = nowIso();
      const stamp = serverStamp(ctx.entityId, ctx.storeId, ctx.user.id, ctx.deviceId);
      const voided = new Set(awaitingPays.map(p => p.id));
      const patch = { awaitingCents: 0, history: (cur.history || []).map(h => voided.has(h.paymentId) ? { ...h, status: 'void', voidedAt: now, voidedBy: ctx.user.name, voidReason: 'order cancelled' } : h), status: 'cancelled', statusHistory: hist(cur, 'cancelled', ctx.user.name, 'till', clean(b.reason, 200), now), updateDue: true, cancelledAt: now, cancelKind: kind, cancelReason: clean(b.reason, 200), feeCents: fee, feeReason: fee ? (started ? 'Production had started: the deposit covers the work and materials spent' : clean(b.feeReason, 200)) : '', refunds, refundedCents: refunded, cancelledByUid: ctx.user.id, cancelledByName: ctx.user.name, approvers: [...approvers].map(([uid, name]) => ({ uid, name })), updatedAt: now };
      const writes = [{ update: true, coll: 'specialOrders', id: so.id, data: patch }];
      for (const p of awaitingPays) writes.push({ update: true, coll: 'payments', id: p.id, data: { status: 'void', voidedAt: now, voidedByUid: ctx.user.id, voidedByName: ctx.user.name, voidReason: 'order cancelled' } });
      for (const rf of refunds) {
        writes.push({ create: true, coll: 'refunds', id: randomId('rf_'), data: { specialOrderId: so.id, specialOrderDocNo: so.docNo, registerId: ctx.registerId || '', shiftId: ctx.shiftId || '', ...rf, ...stamp, serverReceivedAt: now } });
        writes.push({ create: true, coll: 'payments', id: randomId('pay_'), data: { docType: 'refund', docId: so.id, docNo: so.docNo, registerId: ctx.registerId || '', shiftId: ctx.shiftId || '', method: rf.method, amountCents: -rf.amountCents, ref: rf.ref, status: 'paid', ...stamp, serverReceivedAt: now } });
      }
      if (credit) writes.push({ update: true, coll: 'customers', id: customer.id, data: { storeCreditCents: (customer.storeCreditCents || 0) + credit, updatedAt: now } });
      writes.push(auditRow(ctx, 'specialOrder.cancel', so, { kind, feeCents: fee, refundedCents: refunded, methods: refunds.map(x => x.method) }, approvers, stamp, now));
      return { writes, result: { order: { ...cur, ...patch, id: so.id }, refunds } };
    } });
    if (so.factory && so.factory.orders && so.factory.orders.length) r.order.factory = (await cancelAtFactory(ctx, 'specialOrders', so, so.factory.orders, clean(b.reason, 200))).factory;
    return r;
  },

  // ---- the factory
  async factoryCompanies(event, b) {
    const { user: u } = await requireMember(event);
    const entityId = clean(b.entityId, 20);
    if (u.role !== 'owner') throw new Reject(403, 'This is for the owner.');
    const settings = (await getDoc('settings', entityId)) || {};
    // the factory companies, and the Production Manager's portals (a portal is a relay company, made when first linked)
    const companies = [...portalChoices(), ...(await listCompanies()).filter(c => !isPortal(c.id))];
    const linked = factoryCfg(settings);
    return { ok: true, companies, linked: linked && linked.portal ? { ...linked, supplier: PORTALS[linked.companyId].supplier, ...(portalConfigured() ? {} : { problem: NOT_CONFIGURED }) } : linked };
  },
  async factoryLink(event, b) {
    const { uid, user: u } = await requireMember(event);
    const entityId = clean(b.entityId, 20);
    if (u.role !== 'owner' || !inEntity(u, entityId)) throw new Reject(403, 'This is for the owner.');
    const companyId = clean(b.companyId, 60);
    const name = !companyId ? '' : isPortal(companyId) ? await ensurePortalCompany(companyId) : await companyNamed(companyId);
    if (companyId && !name) throw new Reject(404, 'No such factory company.');
    // which lines go: every line, or only those in the chosen categories or named with the chosen words (b.only); a link
    // saved without saying keeps what was chosen before for the same company
    const before = ((await getDoc('settings', entityId)) || {}).factory || {};
    const only = b.only !== undefined ? onlyOf({ only: b.only }) : (before.companyId === companyId ? onlyOf(before) : null);
    const factory = companyId ? { companyId, companyName: name, linkedAt: nowIso(), linkedBy: u.name, ...(only ? { only } : {}) } : {};
    await patchDoc('settings', entityId, { factory });
    await audit({ action: companyId ? 'factory.link' : 'factory.unlink', docType: 'settings', docId: entityId, docNo: '', actorUid: uid, actorName: u.name, details: { companyId, name, only: only || 'every line' }, entityId, storeId: '', deviceId: 'web' });
    // a portal: the feed is asked to run now, so the portal's supplier is in the Production Manager before the first order
    const fed = companyId && isPortal(companyId) ? await pokePortal() : null;
    return { ok: true, linked: companyId ? { companyId, companyName: name, only, ...(isPortal(companyId) ? { portal: true, supplier: PORTALS[companyId].supplier, reached: !!(fed && fed.ok), ...(fed && !fed.ok ? { problem: fed.error } : {}) } : {}) } : null };
  },
  // send the order to the factory: only ever on request, never by itself
  async factorySend(event, b) {
    const ctx = await whoAndWhere(event, b, { noShift: true });
    approved(ctx, b.approvalToken, 'specialOrder', 'supervisor', 'Sending an order to the factory');
    const so = await loadOrder(ctx, b.orderId);
    if (!['depositPaid', 'inProduction', 'ready'].includes(so.status)) throw new Reject(409, `Order ${so.docNo} is ${so.status}: the factory gets it once the deposit is paid.`);
    const order = await pushToFactory(ctx, so);
    if (order.factory && order.factory.error) throw new Reject(502, order.factory.error);
    return { ok: true, order, ...(await onPortal(order)) };
  },
  // what the factory says now, and the order moved along if it has
  async factorySync(event, b) {
    const ctx = await whoAndWhere(event, b, { noShift: true });
    const so = await loadOrder(ctx, b.orderId);
    if (!so.factory || !so.factory.orders || !so.factory.orders.length) throw new Reject(409, `Order ${so.docNo} has not been sent to the factory.`);
    if (isPortal(so.factory.companyId)) await pokePortal({ full: true });    // what the portal says now, first
    const order = await syncFromFactory(so);
    return { ok: true, order };
  }
};

// ---- the factory (lib/factory-bridge.mjs): the order written into the linked company when someone sends it, its status read back
const FORWARD_SPECIAL = { depositPaid: ['inProduction', 'ready'], inProduction: ['ready'] };
const pushToFactory = (ctx, so) => pushBridge(ctx, 'specialOrders', so, 'custom');
// sent to a Production Manager portal: the feed run now, to carry it there; `now` false with the reason when it did not go across
const onPortal = async (order) => { if (!(order.factory && isPortal(order.factory.companyId))) return {}; const fed = await pokePortal(); return { portal: { supplier: PORTALS[order.factory.companyId].supplier, now: fed.ok === true, ...(fed.ok ? {} : { problem: fed.error }) } }; };
const syncFromFactory = (so) => syncBridge('specialOrders', so, FORWARD_SPECIAL);

// a status step: only forward, only inProduction or ready from here (delivery and cancellation have their own actions)
async function setStatus(so, b, { byName, source, ctx }) {
  const status = clean(b.status, 20);
  if (!['inProduction', 'ready'].includes(status)) throw new Reject(400, 'The status can move to inProduction or ready here.');
  if (so.status === status) return { ok: true, order: so, same: true };
  if (!NEXT[so.status] || !NEXT[so.status].includes(status)) throw new Reject(409, `Order ${so.docNo} is ${so.status}: it cannot go to ${status}${so.status === 'quoted' ? ' before the deposit is paid' : ''}.`);
  const now = nowIso();
  const patch = { status, statusHistory: hist(so, status, byName, source, clean(b.note, 200), now), updateDue: true, updatedAt: now };
  if (b.factoryRef) patch.factoryRef = clean(b.factoryRef, 60);
  if (/^\d{4}-\d{2}-\d{2}$/.test(b.expectedAt || '')) patch.expectedAt = b.expectedAt;
  await patchDoc('specialOrders', so.id, patch);
  await audit({ action: 'specialOrder.status', docType: 'specialOrder', docId: so.id, docNo: so.docNo, actorUid: ctx ? ctx.user.id : 'factory', actorName: byName, details: { from: so.status, to: status, source, note: clean(b.note, 200) }, entityId: so.entityId, storeId: so.storeId, deviceId: ctx ? ctx.deviceId : 'factory' });
  return { ok: true, order: { ...so, ...patch } };
}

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
    console.error('pos-special failed:', e);
    return json(500, { error: 'Something went wrong on the server. Nothing was written; try again.' });
  }
};

// every request works in its own customer's space (lib/pos.mjs)
export const handler = withGroup(handleRequest);
