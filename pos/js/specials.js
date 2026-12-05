// Retail POS — the Sales orders tab: made-to-order furniture, a deposit now and the rest before delivery. A new order
// is opened from the cart: the specification per item (model, size,
// fabric, colour, legs, notes, a photo from the phone), the deposit, and the
// customer's sign-off with the no-change-of-mind clause signed on the
// screen. Then payments at any till, a WhatsApp update at each status (the
// factory app or a supervisor moves the status), a delivery booking, the
// hand-over with a signed delivery note into a tax invoice, and
// cancellation by a manager. The server (pos-special) writes it all.
import { API } from './config.js';
import * as auth from './auth.js';
import { esc, toast, field, row, val, openModal, money, niceDate, niceTime, empty } from './ui.js';
import { centsOf, randsOf, pctOf } from './money.js';
import { specialSettings, signoffText, STATUS_LABEL, NEXT, SPEC_FIELDS, CANCEL_KINDS, SALES_LABEL, SALES_NEXT, isUrgent } from './special-terms.js';
import { openReceipt } from './receiptui.js';
import { whatsappUrl, specLines } from './receipt.js';
import { padHtml, wirePad } from './signpad.js';
import { saveAddress } from './customers.js';
import { sendLink } from './clientlink.js';
import { icon } from './icons.js';
import { METHOD, payMethods, proofFields, proofNote, tenderFrom, PAY_STATE } from './tender.js';
import { dueChip } from './notify.js';
import { xlsxBytes, XLSX_TYPE } from './xlsx.js';
import { download } from './csv.js';

export const so = { filter: 'open', q: '' };
let ctx = { repaint() {}, data: () => ({}) };
export const setContext = (c) => { ctx = { ...ctx, ...c }; };
const d = () => ctx.data();   // { store, entity, settings, specials, registerId, shiftOpen }
const where = () => auth.session.device ? auth.deviceBody() : { entityId: d().entity.id, storeId: d().store.id, registerId: '' };
const today = () => new Date().toISOString().slice(0, 10);
const newId = (p) => p + '-' + (auth.deviceId() || 'web') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
const OPEN = ['quoted', 'depositPaid', 'inProduction', 'ready', 'outForDelivery'];
const CHIP = { quoted: '', depositPaid: 'prod', inProduction: 'prod', ready: 'ok', delivered: '', collected: '', cancelled: 'off' };
const kindLabel = (k) => (CANCEL_KINDS.find(x => x[0] === k) || [k, k])[1];
const one = (id) => (d().specials || []).find(o => o.id === id);
const addr = (a) => a ? [a.line1, a.line2, a.city, a.code].filter(Boolean).join(', ') : '';

// ---------------------------------------------------------------- html --
export function specialsHtml() {
  const dd = d();
  if (!dd.store) return `<div class="page-head"><h1>Sales orders</h1></div><div class="card muted">Pick a store first.</div>`;
  const all = dd.specials || [];
  const rows = soRows(all);
  const open = all.filter(o => OPEN.includes(o.status));
  const due = all.filter(o => o.updateDue && o.status !== 'quoted').length;
  return `<div class="page-head"><h1>Sales orders</h1><p class="sub">${open.length} open · ${esc(money(open.reduce((n, o) => n + o.balanceCents, 0)))} still to come in${due ? ' · ' + due + ' update' + (due === 1 ? '' : 's') + ' to send' : ''}${all.filter(o => o.status === 'ready').length ? ' · ' + all.filter(o => o.status === 'ready').length + ' ready' : ''}</p></div>
    <div class="toolbar">
      <input id="so-q" class="search" type="search" placeholder="Number, customer, phone, item, factory ref" value="${esc(so.q)}">
      <select id="so-filter">${[['open', 'Open'], ['quoted', 'Quoted'], ['depositPaid', 'Deposit paid'], ['inProduction', 'In production'], ['ready', 'Ready'], ['outForDelivery', 'Out for delivery'], ['done', 'Delivered / collected'], ['cancelled', 'Cancelled'], ['all', 'All']].map(x => `<option value="${x[0]}"${so.filter === x[0] ? ' selected' : ''}>${x[1]}</option>`).join('')}</select>
      <button class="btn ghost sm" data-act="so-export"${rows.length ? '' : ' disabled'}>Export to Excel</button><span class="muted">New orders start from the cart under Sell (made-to-order items).</span>
    </div>
    ${rows.length ? `<div class="card" style="padding:0;overflow:auto"><table class="tbl lb-tbl so-tbl"><thead><tr><th>No</th><th>Customer</th><th>What</th><th>Expected</th><th class="r">Price</th><th class="r">Paid</th><th class="r">Balance</th><th>Status</th><th></th></tr></thead>
      <tbody>${rows.map(o => `<tr class="${OPEN.includes(o.status) ? '' : 'off'}" data-act="so-open" data-id="${esc(o.id)}" title="Open the order"><td><strong>${esc(o.docNo)}</strong>${isUrgent(o) && OPEN.includes(o.status) ? ' <span class="chip urgent">Urgent</span>' : ''}${o.source === 'shopify' ? `<div class="muted">Shopify ${esc((o.shopify || {}).name || '')}</div>` : ''}${o.factoryRef ? `<div class="muted">${esc(o.factoryRef)}</div>` : ''}</td><td>${esc(o.customerSnapshot ? o.customerSnapshot.name : '')}<div class="muted">${esc(o.customerSnapshot ? o.customerSnapshot.phone : '')}</div></td><td>${esc(o.lines.map(l => l.qty + ' × ' + l.name).join(', '))}</td><td class="muted">${esc(niceDate(o.expectedAt))}</td><td class="r">${esc(money(o.totalCents))}</td><td class="r">${esc(money(o.paidCents))}</td><td class="r"><strong>${esc(money(o.balanceCents))}</strong></td><td><span class="chip ${CHIP[o.status] || ''}">${esc(STATUS_LABEL[o.status] || o.status)}</span>${dueChip(d().settings, o)}${o.awaitingCents && OPEN.includes(o.status) ? '<span class="chip late">awaiting bank</span>' : ''}</td><td class="r"><button class="btn ghost sm" data-act="so-open" data-id="${esc(o.id)}">Open</button></td></tr>`).join('')}</tbody></table></div>`
      : empty(so.filter === 'open' ? 'No open sales orders' : 'Nothing here', so.filter === 'open' ? 'Ring a made-to-order item up under Sell, add the customer, and tap Sales order.' : '')}` + salesOrdersHtml();
}

// the list as shown: the filter and the search applied, open first, urgent first, by expected date
function soRows(all) {
  const q = so.q.trim().toLowerCase();
  return all.filter(o => (so.filter === 'all' || (so.filter === 'open' ? OPEN.includes(o.status) : so.filter === 'done' ? /^(delivered|collected)$/.test(o.status) : o.status === so.filter)) && (!q || [o.docNo, o.customerSnapshot && o.customerSnapshot.name, o.customerSnapshot && o.customerSnapshot.phone, o.factoryRef, ...o.lines.map(l => l.name)].some(x => String(x || '').toLowerCase().includes(q))))
    .sort((a, b) => (OPEN.includes(a.status) ? 0 : 1) - (OPEN.includes(b.status) ? 0 : 1) || (isUrgent(b) ? 1 : 0) - (isUrgent(a) ? 1 : 0) || String(a.expectedAt).localeCompare(String(b.expectedAt)));
}

// ---------------------------------------------------------- sales orders --
// a made-to-order item sold as an ordinary sale: invoiced at the till, built by the factory, handed over here
const SX_OPEN = ['open', 'inProduction', 'ready'];
const SX_CHIP = { open: 'prod', inProduction: 'prod', ready: 'ok', delivered: '', collected: '', cancelled: 'off' };
const sx = { filter: 'open' };
const oneSales = (id) => (d().salesOrders || []).find(o => o.id === id);
function salesOrdersHtml() {
  const all = d().salesOrders || [];
  if (!all.length) return '';
  const rows = all.filter(o => sx.filter === 'all' || (sx.filter === 'open' ? SX_OPEN.includes(o.status) : !SX_OPEN.includes(o.status)))
    .sort((a, b) => (SX_OPEN.includes(a.status) ? 0 : 1) - (SX_OPEN.includes(b.status) ? 0 : 1) || String(a.expectedAt).localeCompare(String(b.expectedAt)));
  const open = all.filter(o => SX_OPEN.includes(o.status));
  const due = all.filter(o => o.updateDue).length;
  return `<div class="page-head"><h1>Paid in full, made to order</h1><p class="sub">${open.length} open · made-to-order items paid in full on an invoice, built by the factory${all.filter(o => o.status === 'ready').length ? ' · ' + all.filter(o => o.status === 'ready').length + ' ready' : ''}${due ? ' · ' + due + ' update' + (due === 1 ? '' : 's') + ' to send' : ''}</p></div>
    <div class="toolbar"><select id="sx-filter">${[['open', 'Open'], ['done', 'Handed over / cancelled'], ['all', 'All']].map(x => `<option value="${x[0]}"${sx.filter === x[0] ? ' selected' : ''}>${x[1]}</option>`).join('')}</select><span class="muted">A sales order starts under Sell: ring up a made-to-order item, fill in its specification on the line, add the customer and take payment.</span></div>
    ${rows.length ? `<div class="card" style="padding:0;overflow:auto"><table class="tbl lb-tbl"><thead><tr><th>Invoice</th><th>Customer</th><th>What</th><th>Expected</th><th class="r">Value</th><th>Status</th><th>Factory</th><th></th></tr></thead>
      <tbody>${rows.map(o => `<tr class="${SX_OPEN.includes(o.status) ? '' : 'off'}"><td><strong>${esc(o.docNo)}</strong></td><td>${esc((o.customerSnapshot || {}).name || '')}<div class="muted">${esc((o.customerSnapshot || {}).phone || '')}</div></td><td>${esc(o.lines.map(l => l.qty + ' × ' + l.name + (l.cancelledQty ? ' (' + l.cancelledQty + ' credited)' : '')).join(', '))}</td><td class="muted">${esc(niceDate(o.expectedAt))}</td><td class="r">${esc(money(o.totalCents))}</td><td><span class="chip ${SX_CHIP[o.status] || ''}">${esc(SALES_LABEL[o.status] || o.status)}</span>${dueChip(d().settings, o)}</td><td class="muted">${esc(o.factoryRef || (o.factory && o.factory.error ? 'not sent' : ''))}</td><td class="r"><button class="btn ghost sm" data-act="so-sales-open" data-id="${esc(o.id)}">Open</button></td></tr>`).join('')}</tbody></table></div>` : empty('No open sales orders', '')}`;
}
function openSalesDetail(id) {
  const o = oneSales(id); if (!o) return;
  const sup = auth.atLeast('supervisor');
  const can = (to) => SX_OPEN.includes(o.status) && SALES_NEXT[o.status] && SALES_NEXT[o.status].includes(to);
  const { wrap } = openModal('Sales order · invoice ' + o.docNo, `<div class="lb-detail">
    <div class="lb-head"><span class="chip ${SX_CHIP[o.status] || ''}">${esc(SALES_LABEL[o.status] || o.status)}</span>${dueChip(d().settings, o)}<span class="muted">Sold ${esc(niceDate(o.openedAt))} by ${esc(o.cashierName)} · expected ${esc(niceDate(o.expectedAt))} · ${esc((o.customerSnapshot || {}).name || '')} ${esc((o.customerSnapshot || {}).phone || '')}${o.paidInFull === false ? ' · on account' : ' · paid'}</span></div>
    <div class="grid two">
      <div><h3>What</h3>${o.lines.map(l => `<div class="x-row"><span>${esc(l.qty + ' × ' + l.name)}${l.cancelledQty ? ' <span class="chip off">' + l.cancelledQty + ' credited</span>' : ''}${l.spec ? '<div class="muted">' + esc(specLines(l.spec).join(' · ')) + '</div>' : ''}${l.note ? '<div class="muted">' + esc(l.note) + '</div>' : ''}</span><span>${esc(money(l.netCents))}</span></div>`).join('')}</div>
      <div><h3>Progress</h3>${(o.statusHistory || []).map(h => `<div class="x-row"><span>${esc(SALES_LABEL[h.status] || h.status)}${h.note ? ' · ' + esc(h.note) : ''}</span><span class="muted">${esc(niceDate(h.at))} · ${esc(h.byName)}${h.source === 'factory' ? ' (factory)' : ''}</span></div>`).join('')}
        ${(o.updates || []).length ? '<h3>Updates sent</h3>' + o.updates.map(u => `<div class="x-row"><span>${esc(u.reason === 'eta' ? 'New expected date' : SALES_LABEL[u.status] || u.status)} by ${esc(u.how)}${u.to ? ' to ' + esc(u.to) : ''}</span><span class="muted">${esc(niceDate(u.at))} · ${esc(u.byName)}</span></div>`).join('') : ''}${o.notifyError ? `<p class="warn">${esc(o.notifyError)}</p>` : ''}
        ${o.handover ? `<p class="ok">${esc(SALES_LABEL[o.status])} ${esc(niceDate(o.handover.at))}${o.handover.signedBy ? ' · signed by ' + esc(o.handover.signedBy) : ''}</p>` : ''}
        ${o.status === 'cancelled' ? `<p class="warn">Cancelled ${esc(niceDate(o.cancelledAt))}${o.cancelReason ? ': ' + esc(o.cancelReason) : ''}</p>` : ''}</div>
    </div>
    ${factoryLine(o)}
    <div class="card-actions lb-acts">
      ${o.factory && (o.factory.orders || []).length && SX_OPEN.includes(o.status) ? `<button class="btn" data-act="so-sales-sync" data-id="${esc(o.id)}">Check factory</button>` : ''}
      ${sup && factoryLinked() && !(o.factory && (o.factory.orders || []).length) && SX_OPEN.includes(o.status) ? `<button class="btn" data-act="so-sales-send" data-id="${esc(o.id)}">Send to factory</button>` : ''}
      <button class="btn${o.updateDue ? ' primary' : ''}" data-act="so-sales-update" data-id="${esc(o.id)}">${icon('user')} WhatsApp update</button>
      <button class="btn ghost" data-act="sv-note" data-id="${esc(o.id)}" data-coll="salesOrders" title="Write down a follow-up or a complaint on this order (Sales → Service)">${icon('user')} Service note</button>
      ${sup && can('inProduction') ? `<button class="btn" data-act="so-sales-status" data-to="inProduction" data-id="${esc(o.id)}">In production</button>` : ''}
      ${sup && can('ready') ? `<button class="btn" data-act="so-sales-status" data-to="ready" data-id="${esc(o.id)}">Ready</button>` : ''}
      ${SX_OPEN.includes(o.status) ? `<button class="btn primary" data-act="so-sales-handover" data-id="${esc(o.id)}">${icon('truck')} Hand over</button>` : ''}
    </div></div>`, { okLabel: 'Close', cancelLabel: '' });
  wrap.querySelector('.modal-card').classList.add('wide');
}
function freshSales(id, r) { if (r && r.order) { const list = d().salesOrders || []; const i = list.findIndex(x => x.id === id); if (i >= 0) list[i] = { ...list[i], ...r.order }; } return oneSales(id) || (r && r.order); }
async function salesCall(id, action, body, done) {
  const o = oneSales(id); if (!o) return;
  try {
    const r = await auth.api(action, { saleId: o.id, ...body, ...where() }, API.salesOrder);
    freshSales(id, r);
    done(r, o);
    if (ctx.onChange) ctx.onChange(r);
    document.querySelector('#modal') && openSalesDetail(id);
  } catch (e) { toast(noLine(e), 'warn'); }
}
function salesStatus(id, to) { const note = prompt((to === 'ready' ? 'Ready: ' : 'In production: ') + 'a note for the record (optional)', ''); if (note === null) return; return salesCall(id, 'status', { status: to, note }, (r, o) => toast(o.docNo + ' is now ' + SALES_LABEL[to].toLowerCase() + ' · send the customer an update')); }
async function salesUpdate(id) {
  const o = oneSales(id); if (!o) return;
  try {
    const r = await auth.api('update', { saleId: o.id, how: 'whatsapp', ...where() }, API.salesOrder);
    freshSales(id, r);
    if (r.phone) window.open(whatsappUrl(r.phone, r.text), '_blank'); else { await navigator.clipboard.writeText(r.text).catch(() => {}); toast('No phone number: the message is copied.'); }
    if (ctx.onChange) ctx.onChange(r);
    document.querySelector('#modal') && openSalesDetail(id);
  } catch (e) { toast(noLine(e), 'warn'); }
}
function salesHandover(id) {
  const o = oneSales(id); if (!o) return;
  let busy = false;
  const { wrap, close } = openModal('Hand over: invoice ' + o.docNo, `
    <p class="muted">${esc(o.lines.map(l => l.qty + ' × ' + l.name).join(', '))}. The tax invoice was written with the sale${o.paidInFull === false ? ' (on account)' : ''}.</p>
    ${row(field('Received by', 'dn-name', { value: (o.customerSnapshot || {}).name || '' }), field('Collected or delivered', 'dn-kind', { type: 'select', value: 'collect', options: [{ value: 'collect', label: 'Collected at the store' }, { value: 'deliver', label: 'Delivered' }] }))}
    ${field('Note', 'dn-note', { placeholder: 'e.g. small scuff noted' })}
    ${padHtml('dn-pad')}`, { okLabel: 'Hand over', cancelLabel: 'Back', onOk: () => submit() });
  const pad = wirePad(wrap.querySelector('#dn-pad'));
  async function submit() {
    if (busy) return false;
    if (pad.isEmpty() && !confirm('No signature. Hand over without one?')) return false;
    busy = true;
    try {
      const r = await auth.api('handover', { saleId: o.id, kind: val(wrap, 'dn-kind'), signedBy: val(wrap, 'dn-name'), signature: pad.dataUrl(), note: val(wrap, 'dn-note'), ...where() }, API.salesOrder);
      close(true); freshSales(id, r);
      toast(o.docNo + ' handed over · send the customer an update');
      if (ctx.onChange) ctx.onChange(r);
      return true;
    } catch (e) { busy = false; toast(noLine(e), 'warn'); return false; }
  }
}

// the list as shown, to Excel: one row per order, rands as numbers so the sheet adds up
function exportOrders() {
  const list = soRows(d().specials || []);
  if (!list.length) return toast('Nothing in the list to export.', 'warn');
  const r = (c) => Math.round(c || 0) / 100, cs = (o) => o.customerSnapshot || {}, b = (v) => ({ v, s: 'b' }), m = (c) => ({ v: r(c), s: 'm' });
  const head = ['Number', 'Order date', 'Shopify order', 'Factory ref', 'Customer', 'Phone', 'Email', 'Items', 'Expected', 'Price', 'Paid', 'Balance', 'Awaiting the bank', 'Status', 'Urgent', 'Update to send'];
  const rows = [head.map(b), ...list.map(o => [o.docNo || '', niceDate(o.clientCreatedAt || o.createdAt), o.source === 'shopify' ? (o.shopify || {}).name || '' : '', o.factoryRef || '', cs(o).name || '', cs(o).phone || '', cs(o).email || '',
    (o.lines || []).map(l => l.qty + ' × ' + l.name).join(', '), o.expectedAt ? niceDate(o.expectedAt) : '', m(o.totalCents), m(o.paidCents), m(o.balanceCents), m(o.awaitingCents), STATUS_LABEL[o.status] || o.status, isUrgent(o) ? 'Yes' : '', o.updateDue && o.status !== 'quoted' ? 'Yes' : '']),
    [], [b('Total'), '', '', '', '', '', '', b(list.length + ' order' + (list.length === 1 ? '' : 's')), '', { v: r(list.reduce((n, o) => n + (o.totalCents || 0), 0)), s: 'bm' }, { v: r(list.reduce((n, o) => n + (o.paidCents || 0), 0)), s: 'bm' }, { v: r(list.reduce((n, o) => n + (o.balanceCents || 0), 0)), s: 'bm' }, { v: r(list.reduce((n, o) => n + (o.awaitingCents || 0), 0)), s: 'bm' }]];
  const store = (d().store || {}).name || '';
  download(xlsxBytes({ sheet: 'Sales orders', rows, widths: [22, 12, 12, 14, 24, 15, 26, 70, 12, 12, 12, 12, 12, 16, 8, 10] }), 'Sales orders' + (store ? ' ' + store : '') + ' ' + new Date().toISOString().slice(0, 10) + '.xlsx', XLSX_TYPE);
  toast(list.length + ' sales order' + (list.length === 1 ? '' : 's') + ' saved to Excel');
}

// ------------------------------------------------------------ actions --
export async function action(act, b) {
  const id = b.dataset.id;
  if (act === 'so-export') return exportOrders();
  if (act === 'so-open') return openDetail(id);
  if (act === 'so-pay') return pay(id);
  if (act === 'so-pay-confirm') return bankPayment(id, b.dataset.pid, true);
  if (act === 'so-pay-void') return bankPayment(id, b.dataset.pid, false);
  if (act === 'so-update') return update(id, b.dataset.status || '');
  if (act === 'so-link') return sendLink('order', id, where());
  if (act === 'so-dispatch') return dispatch(id);
  if (act === 'so-urgent') return urgent(id);
  if (act === 'so-confirm') return confirmDay(id);
  if (act === 'so-status') return status(id, b.dataset.to);
  if (act === 'so-factory-sync') return factorySync(id);
  if (act === 'so-sales-open') return openSalesDetail(id);
  if (act === 'so-sales-sync') return salesCall(id, 'factorySync', {}, (r, o) => toast(r.order.status !== o.status ? o.docNo + ' is now ' + SALES_LABEL[r.order.status].toLowerCase() : 'The factory: ' + (r.order.factory.orders || []).map(x => x.orderNo + ' ' + x.status).join(', ')));
  if (act === 'so-sales-send') return salesCall(id, 'factorySend', {}, (r, o) => toast(o.docNo + ' is at the factory: ' + sentText(r.order, r.portal), r.portal && !r.portal.now ? 'warn' : undefined));
  if (act === 'so-sales-status') return salesStatus(id, b.dataset.to);
  if (act === 'so-sales-update') return salesUpdate(id);
  if (act === 'so-sales-handover') return salesHandover(id);
  if (act === 'so-factory-send') return factorySend(id);
  if (act === 'so-book') return book(id);
  if (act === 'so-deliver') return deliver(id);
  if (act === 'so-cancel') return cancel(id);
  if (act === 'so-edit') return editDetails(id);
  if (act === 'so-print-order') { const o = one(id); if (o) openReceipt(docOf(o, 'order')); return; }
  if (act === 'so-print-delivery') { const o = one(id); if (o) openReceipt(docOf(o, 'delivery')); return; }
  if (act === 'so-print-cancel') { const o = one(id); if (o) openReceipt(docOf(o, 'cancel')); return; }
}
export function onInput(id, value) { if (id === 'so-q') { so.q = value; ctx.repaint(); const q = document.getElementById('so-q'); if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); } } }
export function onChange(e) { if (e.target.id === 'so-filter') { so.filter = e.target.value; ctx.repaint(); } if (e.target.id === 'sx-filter') { sx.filter = e.target.value; ctx.repaint(); } }

// ------------------------------------------------------- the documents --
export function docOf(o, docKind, extra = {}) {
  const dd = d();
  const base = { ...o, id: o.id, series: 'SO', docKind, clientCreatedAt: o.openedAt, cashierName: o.cashierName, entity: dd.entity, store: dd.store, settings: dd.settings };
  const common = { entity: dd.entity, store: dd.store, settings: dd.settings };
  if (docKind === 'order') { const am = (o.signoff && o.signoff.amendments) || []; return { sale: { ...base, docKind: o.status === 'quoted' ? 'quote' : 'order', terms: o.signoff.text, signature: o.signoff.signature, signedBy: o.signoff.signedBy, sections: [{ title: 'Payment', rows: [['Deposit to start', money(o.minDepositCents)], ['Paid', money(o.paidCents)], ['Balance before delivery', money(o.balanceCents), true], ['Expected', niceDate(o.expectedAt)]] }, ...(am.length ? [{ title: 'Changed after sign-off', rows: am.map(x => [niceDate(x.at) + ' · ' + x.byName, changesText(x.changes)]) }] : [])] }, lines: o.lines, payments: [], ...common, copy: !!extra.copy }; }
  if (docKind === 'payment') { const aw = (extra.payments || []).some(p => p.status === 'awaiting'); return { sale: { ...base, clientCreatedAt: extra.at, cashierName: auth.session.user.name, noTotals: true, changeCents: extra.changeCents || 0, paidStatus: aw ? 'awaiting' : 'paid', refLabel: `Sales order ${o.docNo} · ${o.customerSnapshot.name}`, sections: [{ title: '', rows: [[aw ? 'Recorded, awaiting the bank' : 'Paid now', money(extra.amountCents), true], ['Paid so far', money(o.paidCents)], ...(o.awaitingCents ? [['Awaiting the bank', money(o.awaitingCents)]] : []), ['Balance', money(o.balanceCents), true], ['Status', STATUS_LABEL[o.status] || o.status]] }] }, lines: [], payments: extra.payments || [], ...common }; }
  if (docKind === 'delivery') { const dv = o.delivery || {}; const dn = o.deliveryNote; const kind = (dn && dn.kind) || dv.kind || (o.status === 'collected' ? 'collect' : 'deliver'); return { sale: { ...base, clientCreatedAt: (dn && dn.at) || new Date().toISOString(), cashierName: (dn && dn.byName) || dv.driverName || auth.session.user.name, noTotals: true, refLabel: kind === 'collect' ? 'Collected at ' + dd.store.name : 'Delivered to ' + (addr(dv.address) || addr(o.customerSnapshot.address)), sections: [{ title: '', rows: [...(dv.date ? [[kind === 'collect' ? 'Collection' : 'Delivery', niceDate(dv.date) + (dv.slot ? ' · ' + dv.slot : '')]] : []), ...(dv.driverName ? [['Driver', dv.driverName]] : []), ['Paid in full', money(o.paidCents)], ...(o.completedDocNo ? [['Tax invoice', o.completedDocNo]] : [])] }], ...(dn && dn.signature ? { signature: dn.signature, signedBy: dn.signedBy } : { signLine: 'I have received the goods above, made to my specification, in good order.' }) }, lines: o.lines, payments: [], ...common }; }
  return { sale: { ...base, clientCreatedAt: o.cancelledAt || new Date().toISOString(), cashierName: o.cancelledByName || auth.session.user.name, noTotals: true, refLabel: `Sales order ${o.docNo} · ${o.customerSnapshot.name} · ${kindLabel(o.cancelKind)}${o.cancelReason ? ' · ' + o.cancelReason : ''}`,
    sections: [{ title: 'Settlement', rows: [['Price', money(o.totalCents)], ['Paid in', money(o.paidCents)], ['Cancellation fee', money(o.feeCents || 0)], ...(o.feeReason ? [['Why', o.feeReason]] : []), ['Refunded', money(o.refundedCents || 0), true], ...(o.refunds || []).map(r => ['Refund by ' + (METHOD[r.method] || r.method), money(r.amountCents)])] }],
    terms: 'Goods made to the customer’s specification (Consumer Protection Act, section 20(2)(b)): once production has started the deposit covers the work and materials spent; before that nothing is charged.' }, lines: [], payments: [], ...common };
}

const changesText = (ch) => (ch || []).map(c => c.field + ': ' + (c.before || '—') + ' → ' + (c.after || '—')).join('; ');

// --------------------------------------------------------------- new --
// a photo from the phone, shrunk to fit in the order
function shrink(file) {
  return new Promise((resolve) => {
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => { const k = Math.min(1, 800 / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url); let q = 0.75, out = c.toDataURL('image/jpeg', q); while (out.length > 280000 && q > 0.3) { q -= 0.15; out = c.toDataURL('image/jpeg', q); } resolve(out); };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(''); };
    img.src = url;
  });
}
// from the cart: openNew(cart, totals, onDone)
export function openNew(cart, t, onDone) {
  const dd = d();
  if (!cart.customer) return toast('A sales order needs the customer: add them to the sale first.', 'warn');
  if (cart.lines.some(l => l.type === 'voucher' || l.type === 'bundle')) return toast('Gift vouchers and bundles cannot go on a sales order: sell those on their own.', 'warn');
  // a stock item on a sales order is ordered for this client (made, or brought in): it carries a specification like a
  // made-to-order one, and no stock is taken for it
  const made = (l) => l.type === 'mto' || l.type === 'stock';
  if (!cart.lines.length) return toast('Nothing here can be ordered: add an item first.', 'warn');
  const ss = specialSettings(dd.settings);
  const methods = payMethods(dd, cart.customer.storeCreditCents > 0 ? ['storeCredit'] : []);
  const minDep = pctOf(t.totalCents, ss.minDepositPct);
  const photos = {};
  let busy = false, pad = null;
  const expected = new Date(Date.now() + ss.leadDays * 86400000).toISOString().slice(0, 10);
  // the client as on file; a sales order is no tax invoice, so the address waits for the hand-over
  const ca = cart.customer.address || {}, hasAddr = !!String(ca.line1 || ca.city || '').trim();
  const big = !!dd.entity.vatRegistered && t.totalCents > 500000;
  const { wrap, close } = openModal('Sales order for ' + cart.customer.name, `
    <div class="lb-new">
      <div class="lb-new-left">
        <div class="muted">${t.pieces} item${t.pieces === 1 ? '' : 's'} · <strong>${esc(money(t.totalCents))}</strong>${cart.customer.phone ? ' · ' + esc(cart.customer.phone) : ' · <span class="warn">no phone number for updates</span>'}</div>
        ${cart.lines.map((l, i) => made(l) ? `<div class="card so-spec"><h3>${esc(l.qty + ' × ' + l.name)} · ${esc(money(l.qty * l.unitPriceCents - (l.discountCents || 0)))}</h3>
          <div class="grid two">${field('Model', 'so-model-' + i, { value: (l.spec && l.spec.model) || l.name })}${l.spec && l.spec.frame && l.spec.size && !l.variantId ? field('Size (change it on the sale: it sets the price)', 'so-size-' + i, { type: 'select', value: l.spec.size, options: [{ value: l.spec.size, label: l.spec.size }] }) : field('Size', 'so-size-' + i, { value: (l.spec && l.spec.size) || '', placeholder: 'e.g. 2.4 m' })}${field(l.spec && l.spec.fabricId ? 'Fabric (from the catalogue: change it on the sale’s Specification)' : 'Fabric', 'so-fabric-' + i, { value: (l.spec && l.spec.fabric) || '', placeholder: 'e.g. Linen look, or pick one on the sale’s Specification', disabled: !!(l.spec && l.spec.fabricId) })}${field('Colour', 'so-colour-' + i, { value: (l.spec && l.spec.colour) || '', placeholder: 'e.g. Charcoal' })}${field('Legs', 'so-legs-' + i, { value: (l.spec && l.spec.legs) || '', placeholder: 'e.g. Oak, tapered' })}</div>
          ${field('Notes', 'so-notes-' + i, { type: 'textarea', rows: 2, value: (l.spec && l.spec.notes) || '', placeholder: 'Anything else the maker must know' })}
          <label class="so-photo"><span class="btn ghost sm">${icon('camera')} Photo</span><input type="file" accept="image/*" capture="environment" data-photo="${i}" hidden><img id="so-ph-${i}" class="spec-thumb" alt="" hidden></label></div>` : `<div class="muted">${esc(l.qty + ' × ' + l.name)} · ${esc(money(l.qty * l.unitPriceCents - (l.discountCents || 0)))}</div>`).join('')}
        <div class="card so-client"><h3>Client</h3><div class="x-row"><span>${esc(cart.customer.name)}</span><span>${esc(cart.customer.phone || 'no cell number')}</span></div>
          ${cart.customer.email ? `<div class="muted">${esc(cart.customer.email)}</div>` : ''}<div class="muted">${hasAddr ? esc(addr(cart.customer.address)) : 'No address yet' + (big ? ': needed at the hand-over, for the tax invoice' : '')}</div></div>
        ${field('Expected by', 'so-expected', { type: 'date', value: expected })}
        <label class="chk"><input type="checkbox" id="so-depnow" checked> Take the deposit now (at least ${esc(money(minDep))}, ${ss.minDepositPct}%)</label>
        <div id="so-deprow">${row(field('Deposit (R)', 'so-dep', { value: randsOf(minDep), inputmode: 'decimal' }), field('Paid by', 'so-method', { type: 'select', value: methods[0], options: methods.map(k => ({ value: k, label: METHOD[k] })) }))}
        ${row(field('Cash given (R)', 'so-given', { value: randsOf(minDep), inputmode: 'decimal' }), '')}${proofFields('so', methods[0])}<p class="muted" id="so-paynote"></p></div>
      </div>
      <div class="lb-new-right">
        <div class="lb-terms" id="so-terms"></div>
        ${field('Customer’s name as signed', 'so-signby', { value: cart.customer.name })}
        ${padHtml('so-pad')}
        <label class="chk"><input type="checkbox" id="so-accept"> The customer has checked the specification and agrees: no change of mind once in production</label>
      </div>
    </div>`, { okLabel: 'Open sales order', cancelLabel: 'Back', onOk: () => submit() });
  wrap.querySelector('.modal-card').classList.add('wide');
  pad = wirePad(wrap.querySelector('#so-pad'));
  // the specification as typed, keeping the catalogue fabric chosen on the sale (the server prices it again)
  const specs = () => cart.lines.map((l, i) => made(l) ? Object.fromEntries(SPEC_FIELDS.map(f => [f[0], val(wrap, 'so-' + f[0] + '-' + i)]).concat([['photo', photos[i] || ''], ['fabricId', (l.spec && l.spec.fabricId) || ''], ['frame', !!(l.spec && l.spec.frame)]])) : null);
  const draft = () => ({ docNo: (dd.entity.specialOrderPrefix || dd.entity.invoicePrefix + '-SO') + '-(new)', customerSnapshot: { name: cart.customer.name }, lines: t.lines.map((l, i) => ({ ...l, spec: specs()[i] })), totalCents: t.totalCents, vatRegistered: !!dd.entity.vatRegistered, minDepositCents: minDep, minDepositPct: ss.minDepositPct, leadDays: ss.leadDays });
  const preview = () => {
    const depNow = wrap.querySelector('#so-depnow').checked;
    wrap.querySelector('#so-deprow').hidden = !depNow;
    const m = val(wrap, 'so-method');
    wrap.querySelector('#so-given').closest('.fld').hidden = m !== 'cash';
    wrap.querySelector('#so-ref').closest('.fld').hidden = m === 'cash' || m === 'card' || m === 'storeCredit'; wrap.querySelector('#so-last4').closest('.fld').hidden = true;
    wrap.querySelector('#so-ref').closest('.fld').querySelector('span').textContent = 'Reference (as on the bank statement)';
    wrap.querySelector('#so-paynote').textContent = proofNote(m, methods.includes('cash'));
    wrap.querySelector('#so-terms').textContent = signoffText(dd.entity, draft());
  };
  wrap.addEventListener('input', preview); wrap.addEventListener('change', async (e) => { if (e.target.dataset.photo != null) { const f = e.target.files && e.target.files[0]; if (f) { const url = await shrink(f); if (url) { photos[e.target.dataset.photo] = url; const im = wrap.querySelector('#so-ph-' + e.target.dataset.photo); im.src = url; im.hidden = false; } } } preview(); }); preview();
  async function submit() {
    if (busy) return false;
    if (!wrap.querySelector('#so-accept').checked) { toast('Tick that the customer agrees to the specification and the terms.', 'warn'); return false; }
    const signedBy = val(wrap, 'so-signby'); if (!signedBy) { toast('The customer’s name, as signed.', 'warn'); return false; }
    if (pad.isEmpty()) { toast('The customer signs in the box.', 'warn'); return false; }
    const deposit = [];
    if (wrap.querySelector('#so-depnow').checked) {
      const dep = centsOf(val(wrap, 'so-dep')); const method = val(wrap, 'so-method');
      if (dep < minDep) { toast(`The deposit must be at least ${money(minDep)} (${ss.minDepositPct}%).`, 'warn'); return false; }
      const tender = tenderFrom(wrap, 'so', method, Math.min(dep, t.totalCents)); if (!tender) return false;
      deposit.push(tender);
    }
    busy = true;
    const sp = specs();
    const body = {
      orderId: newId('so'), clientCreatedAt: new Date().toISOString(), customerId: cart.customerId, expectedAt: val(wrap, 'so-expected'),
      lines: cart.lines.map((l, i) => ({ quoteId: l.quote ? l.quote.id : '', quoteLine: l.quote ? l.quote.lineNo : 0, productId: l.productId, variantId: l.variantId, qty: l.qty, unitPriceCents: l.unitPriceCents, priceOverride: l.priceOverride ? { reason: l.priceOverride.reason, token: l.priceOverride.token } : null, discountCents: l.discountCents, discountPct: l.discountPct, discountReason: l.discountReason, discountToken: l.discountToken || '', note: l.note, custom: !!l.custom, name: l.name, vatClass: l.vatClass, spec: sp[i] })),
      quoteId: cart.quoteId || '', saleDiscountCents: cart.discountCents || 0, saleDiscountPct: cart.discountPct || 0, saleDiscountReason: cart.discountReason || '', saleDiscountToken: cart.discountToken || '', note: cart.note || '',
      totals: { totalCents: t.totalCents, vatCents: t.vatCents }, deposit, signoff: { accepted: true, signedBy, signature: pad.dataUrl() }, ...where()
    };
    try {
      const r = await auth.api('open', body, API.special);
      close(true); onDone && onDone(r);
      toast('Sales order ' + r.order.docNo + (r.order.status === 'depositPaid' ? ' opened, deposit paid' : ' quoted') + (r.payments && r.payments[0] && r.payments[0].changeCents ? ' · change ' + money(r.payments[0].changeCents) : ''));
      openReceipt(docOf(r.order, 'order'));
      if (ctx.onChange) ctx.onChange(r);
      return true;
    } catch (e) { busy = false; toast(e.offline ? 'A sales order needs the line: try again when connected.' : e.message, 'warn'); return false; }
  }
}

// ------------------------------------------------------------ detail --
function openDetail(id) {
  const o = one(id); if (!o) return;
  const sg = o.signoff || {}, dv = o.delivery;
  const sup = auth.atLeast('supervisor');
  const canStatus = (to) => OPEN.includes(o.status) && NEXT[o.status] && NEXT[o.status].includes(to) && to !== 'cancelled' && to !== 'depositPaid';
  openModal(o.docNo + ' · ' + o.customerSnapshot.name, `
    <div class="lb-detail">
      <div class="lb-head"><span class="chip ${CHIP[o.status] || ''}">${esc(STATUS_LABEL[o.status] || o.status)}</span>${isUrgent(o) ? '<span class="chip urgent">Urgent</span>' : ''}${dueChip(d().settings, o)}<span class="muted">Opened ${esc(niceDate(o.openedAt))} by ${esc(o.cashierName)} · expected ${esc(niceDate(o.expectedAt))}${o.factoryRef ? ' · factory ref ' + esc(o.factoryRef) : ''} · ${esc(o.customerSnapshot.phone || 'no phone')}</span></div>
      ${o.lines.map(l => `<div class="so-line"><div class="x-row"><strong>${esc(l.qty + ' × ' + l.name)}</strong><span>${esc(money(l.netCents != null ? l.netCents : l.lineTotalCents))}</span></div>${specLines(l.spec).map(x => `<div class="muted">${esc(x)}</div>`).join('')}${l.spec && l.spec.photo ? `<img class="spec-thumb" src="${l.spec.photo}" alt="">` : ''}</div>`).join('')}
      <div class="x-row tot"><span>Price</span><strong>${esc(money(o.totalCents))}</strong></div>
      <div class="lb-cols">
        <div><h3>Progress</h3>${(o.statusHistory || []).map(h => `<div class="x-row"><span>${esc(STATUS_LABEL[h.status] || h.status)}${h.note ? ' · ' + esc(h.note) : ''}</span><span class="muted">${esc(niceDate(h.at))} · ${esc(h.byName)}${h.source === 'factory' ? ' (factory)' : ''}</span></div>`).join('')}
          ${dv && dv.requested && !dv.confirmed ? `<p class="warn">The client asked for this day on their order page: confirm it (or rebook).</p>` : ''}${dv && dv.issue ? `<p class="warn">Delivery problem (${esc(dv.issue.by || 'driver')}): ${esc(dv.issue.note)}</p>` : ''}${o.status === 'outForDelivery' ? `<p class="ok">Out for delivery with ${esc(dv.driverName || 'the driver')}${dv.onTheWayAt ? ' · on the way since ' + esc(niceTime(dv.onTheWayAt)) : ''} · tax invoice ${esc(o.completedDocNo || '')}</p>` : ''}${dv ? `<p class="muted">${dv.kind === 'collect' ? 'Collection' : 'Delivery'} booked for ${esc(niceDate(dv.date))}${dv.slot ? ' · ' + esc(dv.slot) : ''}${dv.kind === 'deliver' ? ' · ' + esc(addr(dv.address)) : ''}${dv.driverName ? ' · ' + esc(dv.driverName) : ''}</p>` : ''}
          ${(o.updates || []).length ? `<p class="muted">${o.updates.length} update${o.updates.length === 1 ? '' : 's'} sent, last ${esc(niceDate(o.lastUpdateAt))}${o.updates.some(u => u.auto) ? ` (${o.updates.filter(u => u.auto).length} automatic: ${esc([...new Set(o.updates.filter(u => u.auto).map(u => u.how + ' ' + u.to))].join(', '))})` : ''}</p>` : ''}${o.notifyError ? `<p class="warn">${esc(o.notifyError)}</p>` : ''}</div>
        <div><h3>Money</h3><div class="x-row"><span>Deposit to start</span><span>${esc(money(o.minDepositCents))}</span></div>${(o.history || []).map(h => `<div class="x-row${h.status === 'void' ? ' off' : ''}"><span>${esc(niceDate(h.at))} ${h.n ? 'payment ' + h.n : 'deposit'} · ${esc(h.methods.map(m => METHOD[m] || m).join(', '))}${h.ref ? ' ' + esc(h.ref) : ''}${h.storeId !== o.storeId ? ' · ' + esc(h.storeId) : ''}${h.status === 'awaiting' ? ' · <span class="warn">awaiting the bank</span>' : h.status === 'void' ? ' · not received' + (h.voidReason ? ' (' + esc(h.voidReason) + ')' : '') : h.confirmedBy ? ' · confirmed by ' + esc(h.confirmedBy) : ''}</span><span>${esc(money(h.amountCents))}</span></div>${h.status === 'awaiting' && OPEN.includes(o.status) ? `<div class="btn-row so-bank"><button class="btn sm" data-act="so-pay-confirm" data-id="${esc(o.id)}" data-pid="${esc(h.paymentId)}">${icon('cash')} On the statement: confirm</button><button class="btn ghost sm" data-act="so-pay-void" data-id="${esc(o.id)}" data-pid="${esc(h.paymentId)}">Not received</button></div>` : ''}`).join('')}${o.awaitingCents ? `<div class="x-row warn"><span>Awaiting the bank (a manager confirms)</span><span>${esc(money(o.awaitingCents))}</span></div>` : ''}
          <div class="x-row tot"><span>Paid ${esc(money(o.paidCents))} · balance</span><strong>${esc(money(o.balanceCents))}</strong></div>
          ${o.status === 'cancelled' ? `<p class="warn">Cancelled ${esc(niceDate(o.cancelledAt))}: ${esc(kindLabel(o.cancelKind))}${o.cancelReason ? ' · ' + esc(o.cancelReason) : ''}. Fee ${esc(money(o.feeCents || 0))}, refunded ${esc(money(o.refundedCents || 0))}.</p>` : ''}
          ${/^(delivered|collected)$/.test(o.status) ? `<p class="ok">${esc(STATUS_LABEL[o.status])} ${esc(niceDate(o.completedAt))} · tax invoice ${esc(o.completedDocNo || '')}${o.deliveryNote && o.deliveryNote.signedBy ? ' · signed by ' + esc(o.deliveryNote.signedBy) : ''}</p>` : ''}</div>
      </div>
      ${o.source === 'shopify' ? `<p class="muted">From Shopify order <strong>${esc((o.shopify || {}).name || '')}</strong>: the Shopify order is the tax invoice (the POS writes none); a refund is made on Shopify.</p>` : `<p class="muted">Specification signed off by ${esc(sg.signedBy || '')} on ${esc(niceDate(sg.acceptedAt))}: no change of mind once in production.</p>`}
      ${(o.edits || []).length ? `<p class="muted so-edits">Details changed ${o.edits.length} time${o.edits.length === 1 ? '' : 's'}, last ${esc(niceDate(o.edits[o.edits.length - 1].at))} by ${esc(o.edits[o.edits.length - 1].byName)}: ${esc(changesText(o.edits[o.edits.length - 1].changes))}</p>` : ''}
      ${factoryLine(o)}
      ${OPEN.includes(o.status) && o.status !== 'quoted' && o.balanceCents > 0 ? `<p class="warn so-owed">${esc(money(o.balanceCents))} still owed: no delivery or collection until it is paid in full.</p>` : ''}
      ${['depositPaid', 'inProduction'].includes(o.status) ? `<p class="muted so-wait">Open until it is made: once it is <strong>Ready</strong> (and the balance is paid) it is handed over with the delivery note and the tax invoice.</p>` : ''}
      <div class="card-actions lb-acts">
        ${OPEN.includes(o.status) && o.balanceCents > 0 ? `<button class="btn primary" data-act="so-pay" data-id="${esc(o.id)}">${icon('cash')} Take a payment</button>` : ''}
        ${o.status === 'ready' && dv && dv.requested && !dv.confirmed ? `<button class="btn primary" data-act="so-confirm" data-id="${esc(o.id)}">${icon('truck')} Confirm the client’s day</button>` : ''}
        ${o.status === 'ready' && o.balanceCents <= 0 && dv && dv.kind === 'deliver' && dv.confirmed ? `<button class="btn primary" data-act="so-dispatch" data-id="${esc(o.id)}">${icon('truck')} Dispatch to driver${o.invoiceBy === 'shopify' ? '' : ': tax invoice'}</button>` : ''}
        ${o.status === 'ready' && o.balanceCents <= 0 && !(dv && dv.kind === 'deliver' && dv.confirmed) ? `<button class="btn${dv && dv.kind === 'deliver' ? '' : ' primary'}" data-act="so-deliver" data-id="${esc(o.id)}">${icon('truck')} Hand over: delivery note + tax invoice</button>` : ''}
        ${o.status === 'outForDelivery' ? `<button class="btn" data-act="so-deliver" data-id="${esc(o.id)}">${icon('truck')} Mark delivered (signed here)</button><button class="btn ghost" data-act="so-book" data-id="${esc(o.id)}">Rebook</button><button class="btn ghost" data-act="so-dispatch" data-id="${esc(o.id)}">Change driver</button>` : ''}
        ${o.status !== 'quoted' ? `<button class="btn${o.updateDue ? ' primary' : ''}" data-act="so-update" data-id="${esc(o.id)}">${icon('user')} WhatsApp update</button>` : ''}
        ${sup && OPEN.includes(o.status) ? `<button class="btn ghost" data-act="so-urgent" data-id="${esc(o.id)}">${isUrgent(o) ? 'Not urgent' : 'Mark urgent'}</button>` : ''}
        <button class="btn ghost" data-act="so-link" data-id="${esc(o.id)}">${icon('user')} Send the client their order page</button>
        <button class="btn ghost" data-act="sv-note" data-id="${esc(o.id)}" data-coll="specialOrders" title="Write down a follow-up or a complaint on this order (Sales → Service)">${icon('user')} Service note</button>
        ${o.factory && (o.factory.orders || []).length && OPEN.includes(o.status) ? `<button class="btn" data-act="so-factory-sync" data-id="${esc(o.id)}">Check factory</button>` : ''}
        ${sup && factoryLinked() && !(o.factory && (o.factory.orders || []).length) && ['depositPaid', 'inProduction', 'ready'].includes(o.status) ? `<button class="btn" data-act="so-factory-send" data-id="${esc(o.id)}">Send to factory</button>` : ''}
        ${sup && canStatus('inProduction') ? `<button class="btn" data-act="so-status" data-to="inProduction" data-id="${esc(o.id)}">In production</button>` : ''}
        ${sup && canStatus('ready') ? `<button class="btn" data-act="so-status" data-to="ready" data-id="${esc(o.id)}">Ready</button>` : ''}
        ${OPEN.includes(o.status) && !['quoted', 'outForDelivery'].includes(o.status) ? `<button class="btn" data-act="so-book" data-id="${esc(o.id)}">${icon('truck')} ${dv ? 'Rebook' : 'Book delivery / collection'}</button>` : ''}
        ${OPEN.includes(o.status) && o.status !== 'outForDelivery' ? `<button class="btn ghost" data-act="so-edit" data-id="${esc(o.id)}" title="The customer’s details, the expected date and the note; colour, legs and notes until it goes to the factory">Edit details</button>` : ''}
        ${OPEN.includes(o.status) && o.status !== 'outForDelivery' ? `<button class="btn ghost" data-act="so-cancel" data-id="${esc(o.id)}">Cancel order</button>` : ''}
        <button class="btn ghost" data-act="so-print-order" data-id="${esc(o.id)}">${icon('printer')} Order</button>
        ${dv || /^(delivered|collected)$/.test(o.status) ? `<button class="btn ghost" data-act="so-print-delivery" data-id="${esc(o.id)}">${icon('printer')} Delivery note</button>` : ''}
        ${o.status === 'cancelled' ? `<button class="btn ghost" data-act="so-print-cancel" data-id="${esc(o.id)}">${icon('printer')} Cancellation</button>` : ''}
      </div>
    </div>`, { okLabel: 'Close', cancelLabel: '', onOk: () => true });
}
// the details of an open order put right: the items, the price and the money stay as signed off
function editDetails(id) {
  const o = one(id); if (!o) return;
  const c = o.customerSnapshot || {}, a = c.address || {};
  const atFactory = !!(o.factory && (o.factory.orders || []).length);
  const specOk = ['quoted', 'depositPaid'].includes(o.status) && !atFactory;
  let busy = false;
  openModal('Edit ' + o.docNo, `
    <p class="muted">The items, the price and the money stay as signed off. ${specOk ? 'The colour, legs and notes of a line can still change until the order goes to the factory (a supervisor approves); the model, size and fabric set the price and cannot: that is a new order.' : 'The specification cannot change now: the order is ' + (atFactory ? 'at the factory.' : 'being made.')}</p>
    ${row(field('Name', 'ed-name', { value: c.name || '' }), field('Phone', 'ed-phone', { value: c.phone || '', inputmode: 'tel' }))}
    ${row(field('Email', 'ed-email', { value: c.email || '', type: 'email' }), field('VAT number', 'ed-vat', { value: c.vatNo || '' }))}
    ${row(field('Address line 1', 'ed-line1', { value: a.line1 || '' }), field('Address line 2', 'ed-line2', { value: a.line2 || '' }))}
    ${row(field('City', 'ed-city', { value: a.city || '' }), field('Postal code', 'ed-code', { value: a.code || '' }))}
    ${row(field('Expected by', 'ed-expected', { type: 'date', value: o.expectedAt || '' }), field('Note on the order', 'ed-note', { value: o.note || '' }))}
    ${specOk ? o.lines.map((l, i) => `<h3>${esc(l.qty + ' × ' + l.name)}</h3><p class="muted">${esc([l.spec && l.spec.size, l.spec && l.spec.fabric].filter(Boolean).join(' · ') || 'as the standard product')}</p>${row(field('Colour', 'ed-colour-' + i, { value: (l.spec && l.spec.colour) || '' }), field('Legs', 'ed-legs-' + i, { value: (l.spec && l.spec.legs) || '' }))}${field('Notes', 'ed-notes-' + i, { type: 'textarea', rows: 2, value: (l.spec && l.spec.notes) || '' })}`).join('') : ''}
    ${field('Why', 'ed-reason', { placeholder: 'e.g. The client moved: new delivery address' })}`, {
    okLabel: 'Save', onOk: async (w) => {
      if (busy) return false;
      if (!val(w, 'ed-name')) { toast('The customer needs a name.', 'warn'); return false; }
      const body = { orderId: o.id, reason: val(w, 'ed-reason'), expectedAt: val(w, 'ed-expected'), note: val(w, 'ed-note'),
        customer: { name: val(w, 'ed-name'), phone: val(w, 'ed-phone'), email: val(w, 'ed-email'), vatNo: val(w, 'ed-vat'), address: { line1: val(w, 'ed-line1'), line2: val(w, 'ed-line2'), city: val(w, 'ed-city'), code: val(w, 'ed-code') } },
        lines: specOk ? o.lines.map((l, i) => ({ lineNo: l.lineNo, colour: val(w, 'ed-colour-' + i), legs: val(w, 'ed-legs-' + i), notes: val(w, 'ed-notes-' + i) })) : [], ...where() };
      busy = true;
      try {
        let r;
        try { r = await auth.api('edit', body, API.special); }
        catch (e) {
          if (e.status === 403 && /PIN/.test(e.message)) { const ap = await auth.requireOverride({ minRole: 'supervisor', action: 'specialOrder', docType: 'specialOrder', docId: o.id, details: { docNo: o.docNo, what: 'spec' }, text: e.message }); r = await auth.api('edit', { ...body, approvalToken: ap.token }, API.special); }
          else throw e;
        }
        fresh(id, r); ctx.repaint();
        toast(o.docNo + ' updated');
        openDetail(id);
        return true;
      } catch (e) { busy = false; toast(noLine(e), 'warn'); return false; }
    }
  });
}
function fresh(id, r) { if (r && r.order) { const list = d().specials || []; const i = list.findIndex(x => x.id === id); if (i >= 0) list[i] = { ...list[i], ...r.order }; } return one(id) || (r && r.order); }
const noLine = (e) => e.offline ? 'This needs the line: try again when connected.' : e.message;

// ------------------------------------------------------------- pay --
function pay(id) {
  const o = one(id); if (!o) return;
  const dd = d();
  if (dd.registerId && !dd.shiftOpen) return toast('The register is closed: open it under Register first.', 'warn');
  const methods = payMethods(dd);
  if (!methods.length) return toast('No way to pay here: open the register for cash, or set the store’s payment methods.', 'warn');
  const open = o.balanceCents - (o.awaitingCents || 0);
  if (open <= 0) return toast(money(o.awaitingCents) + ' is awaiting the bank on ' + o.docNo + ': a manager confirms it on the order.', 'warn');
  const suggested = o.status === 'quoted' ? Math.min(open, Math.max(0, o.minDepositCents - o.paidCents - (o.awaitingCents || 0))) || open : open;
  let busy = false;
  const { wrap, close } = openModal('Payment on ' + o.docNo, `
    <div class="muted">${esc(o.customerSnapshot.name)} · balance <strong>${esc(money(o.balanceCents))}</strong>${o.awaitingCents ? ' · ' + esc(money(o.awaitingCents)) + ' awaiting the bank' : ''}${o.status === 'quoted' ? ' · deposit to start ' + esc(money(o.minDepositCents)) : ''}</div>
    ${row(field('Amount (R)', 'sp-amount', { value: randsOf(suggested), inputmode: 'decimal' }), field('Paid by', 'sp-method', { type: 'select', value: methods[0], options: methods.map(k => ({ value: k, label: METHOD[k] })) }))}
    ${row(field('Cash given (R)', 'sp-given', { value: randsOf(suggested), inputmode: 'decimal' }), '')}${proofFields('sp', methods[0])}<p class="muted" id="sp-paynote"></p>
    <div class="pay-quick"><button class="btn ghost sm" type="button" data-sp="${open}">The whole balance</button>${o.status === 'quoted' && o.minDepositCents > o.paidCents ? `<button class="btn ghost sm" type="button" data-sp="${o.minDepositCents - o.paidCents}">The deposit</button>` : ''}</div>
    <div class="pay-change-live" id="sp-change"></div>`, { okLabel: 'Take payment', cancelLabel: 'Back', onOk: () => submit() });
  const live = () => { const m = val(wrap, 'sp-method'); wrap.querySelector('#sp-given').closest('.fld').hidden = m !== 'cash'; wrap.querySelector('#sp-ref').closest('.fld').hidden = m === 'cash' || m === 'card'; wrap.querySelector('#sp-last4').closest('.fld').hidden = true; wrap.querySelector('#sp-ref').closest('.fld').querySelector('span').textContent = 'Reference (as on the bank statement)'; wrap.querySelector('#sp-paynote').textContent = proofNote(m, methods.includes('cash')); const a = centsOf(val(wrap, 'sp-amount')), g = centsOf(val(wrap, 'sp-given')); wrap.querySelector('#sp-change').textContent = m === 'cash' && g >= a && a > 0 ? 'Change ' + money(g - a) : m === 'cash' && a > 0 && g < a ? 'Short by ' + money(a - g) : ''; };
  wrap.addEventListener('input', live); wrap.addEventListener('change', live); live();
  wrap.addEventListener('click', (e) => { const q = e.target.closest('[data-sp]'); if (q) { wrap.querySelector('#sp-amount').value = randsOf(Number(q.dataset.sp)); wrap.querySelector('#sp-given').value = randsOf(Number(q.dataset.sp)); live(); } });
  async function submit() {
    if (busy) return false;
    const amount = centsOf(val(wrap, 'sp-amount')); const method = val(wrap, 'sp-method');
    if (!(amount > 0)) { toast('How much?', 'warn'); return false; }
    if (amount > open) { toast('Only ' + money(open) + ' is owed' + (o.awaitingCents ? ' (' + money(o.awaitingCents) + ' is awaiting the bank)' : '') + '.', 'warn'); return false; }
    const tender = tenderFrom(wrap, 'sp', method, amount); if (!tender) return false;
    busy = true;
    try {
      const r = await auth.api('pay', { orderId: o.id, paymentId: newId('sp'), tenders: [tender], clientCreatedAt: new Date().toISOString(), ...where() }, API.special);
      close(true);
      const after = fresh(id, r);
      const pays = r.payments || []; const chg = pays[0] && pays[0].changeCents || 0;
      toast((r.awaitingCents ? 'Recorded ' + money(amount) + ' by ' + METHOD[method] + ' on ' + o.docNo + ': awaiting the bank, a manager confirms it' : 'Paid ' + money(amount) + ' on ' + o.docNo) + (chg ? ' · change ' + money(chg) : '') + (after.status === 'depositPaid' && o.status === 'quoted' ? ' · deposit paid' + (factoryLinked() ? ': press Send to factory when it should be built' : '') : after.balanceCents <= 0 ? ' · paid in full' : ''));
      openReceipt(docOf(after, 'payment', { at: r.paidAt || new Date().toISOString(), amountCents: amount, payments: pays, changeCents: chg }));
      if (ctx.onChange) ctx.onChange(r);
      return true;
    } catch (e) { busy = false; toast(noLine(e), 'warn'); return false; }
  }
}

// ---------------------------------------------------------- update --
async function update(id, status) {
  const o = one(id); if (!o) return;
  try {
    const r = await auth.api('update', { orderId: o.id, status: status || '', how: 'whatsapp', ...where() }, API.special);
    fresh(id, { order: { updates: [...(o.updates || []), r.update], updateDue: false, lastUpdateAt: r.update.at } });
    if (r.phone) window.open(whatsappUrl(r.phone, r.text), '_blank');
    else { await navigator.clipboard.writeText(r.text).catch(() => {}); openModal('No phone number', `<p>${esc(o.customerSnapshot.name)} has no phone number. The update is copied; send it another way:</p><p class="muted">${esc(r.text)}</p>`, { okLabel: 'Done', cancelLabel: '', onOk: () => true }); }
    toast('Update logged on ' + o.docNo);
    if (ctx.onChange) ctx.onChange(r);
  } catch (e) { toast(noLine(e), 'warn'); }
}
const factoryLinked = () => !!(((d().settings || {}).factory || {}).companyId);
// where the order stands at the factory
function factoryLine(o) {
  const f = o.factory || {};
  const orders = f.orders || [];
  if (orders.length) return `<p class="muted">Factory (${esc(f.companyName || '')}): ${orders.map(x => esc(x.orderNo || x.id) + ' ' + esc(String(x.status || 'new').replace('-', ' '))).join(', ')}${f.lastCheckedAt ? ' · checked ' + esc(niceTime(f.lastCheckedAt)) : ''}${f.error ? ' · <span class="warn">' + esc(f.error) + '</span>' : ''}</p>`;
  if (f.error) return `<p class="warn">${esc(f.error)}</p>`;
  if (factoryLinked() && ['open', 'depositPaid', 'inProduction', 'ready'].includes(o.status)) return '<p class="warn">Not at the factory. It stays here until a supervisor presses <strong>Send to factory</strong>: nothing goes by itself, so items bought from a supplier stay off the factory floor.</p>';
  if (factoryLinked() && o.status === 'quoted') return '<p class="muted">Once the deposit is paid it can be sent to the factory with <strong>Send to factory</strong>.</p>';
  return '';
}
async function factorySync(id) {
  const o = one(id); if (!o) return;
  try {
    const r = await auth.api('factorySync', { orderId: o.id, ...where() }, API.special);
    fresh(id, r);
    toast(r.order.status !== o.status ? o.docNo + ' is now ' + STATUS_LABEL[r.order.status].toLowerCase() + ' · send the customer an update' : 'The factory: ' + (r.order.factory.orders || []).map(x => x.orderNo + ' ' + x.status).join(', '));
    if (ctx.onChange) ctx.onChange(r);
  } catch (e) { toast(noLine(e), 'warn'); }
}
async function factorySend(id) {
  const o = one(id); if (!o) return;
  try {
    const r = await auth.api('factorySend', { orderId: o.id, ...where() }, API.special);
    fresh(id, r);
    toast(o.docNo + ' is at the factory: ' + sentText(r.order, r.portal), r.portal && !r.portal.now ? 'warn' : undefined);
    if (ctx.onChange) ctx.onChange(r);
  } catch (e) { toast(noLine(e), 'warn'); }
}
// what a send put at the factory, for the toast: its order numbers, and how many of the order's lines went when not all did
const sentText = (order, portal) => { const f = order.factory || {}, nos = (f.orders || []).map(x => x.orderNo).filter(Boolean).join(', '); return nos + (f.ofLines && f.sentLines < f.ofLines ? ` (${f.sentLines} of its ${f.ofLines} lines: the rest is not made at the factory)` : '') + (portal ? (portal.now ? ` · on the ${portal.supplier} portal now` : ` · NOT on the ${portal.supplier} portal yet. ${portal.problem || 'It is tried again every five minutes.'}`) : ''); };
// Admin → Settings → Factory: the owner links the company to a Factory Manager company, and says which lines of an
// order go there: every line, or only those in chosen product categories or named with chosen words (a shop that
// sells mostly ready stock sends only what the factory builds). `categories` are the company's product categories.
export async function factoryCard(host, entityId, categories = []) {
  const el = host.querySelector('#se-factory'); if (!el) return;
  let r;
  try { r = await auth.api('factoryCompanies', { entityId }, API.special); } catch (e) { el.innerHTML = `<p class="warn">${esc(e.message)}</p>`; return; }
  const linked = r.linked, only = (linked && linked.only) || null;
  const cats = [...new Set([...categories, ...((only && only.categories) || [])].map(c => String(c || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const has = (c) => !!only && only.categories.some(x => x.toLowerCase() === c.toLowerCase());
  el.innerHTML = `${linked ? `<p>Linked to <strong>${esc(linked.companyName)}</strong>. ${only ? 'Only ' + esc([only.categories.length ? 'the categories ' + only.categories.join(', ') : '', only.words.length ? 'items named ' + only.words.join(', ') : ''].filter(Boolean).join(' and ')) + ' go to the factory; the rest of an order stays at the shop.' : 'Every line of an order goes to the factory.'}</p>${linked.portal ? `<p class="muted">This is a portal in the Production Manager. What is sent shows there on the staff portal under <strong>🏭 ${esc(linked.supplier)}</strong>, and on that supplier's own portal: give the factory its login there, under 🏭 Suppliers → 🔑 Make login. When the factory marks an item done, the order here becomes ready.</p>${linked.problem ? `<p class="warn"><strong>Not connected yet.</strong> ${esc(linked.problem)}</p>` : ''}` : ''}` : '<p class="muted">Not linked: the till moves a sales order along by hand.</p>'}
    ${field('Factory company', 'fa-co', { type: 'select', value: linked ? linked.companyId : '', options: [{ value: '', label: 'None' }, ...(r.companies || []).map(c => ({ value: c.id, label: c.name }))] })}
    ${field('What goes to the factory when an order is sent', 'fa-what', { type: 'select', value: only ? 'only' : 'all', options: [{ value: 'all', label: 'Every line of the order' }, { value: 'only', label: 'Only what the factory makes (chosen below)' }] })}
    <div id="fa-only"${only ? '' : ' hidden'}>
      <div class="fld"><span>Product categories the factory makes</span><div class="fa-cats">${cats.length ? cats.map(c => `<label class="chk"><input type="checkbox" data-facat="${esc(c)}"${has(c) ? ' checked' : ''}> ${esc(c)}</label>`).join('') : '<span class="muted">This company\'s products have no categories yet.</span>'}</div></div>
      ${field('Also any line whose name or code contains (commas between)', 'fa-words', { value: only ? only.words.join(', ') : '', placeholder: 'e.g. Enclosure' })}
      <p class="muted">A line goes to the factory when its product is in a ticked category, or its name or code contains one of the words. Everything else on the order (accessories, delivery) stays at the shop. An order with nothing for the factory is not sent, and says so.</p>
    </div>
    <div class="card-actions"><button class="btn primary" data-act="fa-link">Save factory link</button></div>`;
  if (el.dataset.wired) return;    // one listener per card element: a click on the select must not use it up
  el.dataset.wired = '1';
  el.addEventListener('change', (e) => { if (e.target.id === 'fa-what') el.querySelector('#fa-only').hidden = e.target.value !== 'only'; });
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]'); if (!b || b.dataset.act !== 'fa-link') return; e.preventDefault();
    const some = val(el, 'fa-what') === 'only';
    const choice = some ? { categories: [...el.querySelectorAll('[data-facat]')].filter(x => x.checked).map(x => x.dataset.facat), words: val(el, 'fa-words').split(',').map(x => x.trim()).filter(Boolean) } : { categories: [], words: [] };
    if (some && !choice.categories.length && !choice.words.length) return toast('Tick at least one category, or give a word, for what the factory makes.', 'warn');
    try { const x = await auth.api('factoryLink', { entityId, companyId: val(el, 'fa-co'), only: choice }, API.special); toast(x.linked ? (x.linked.only ? 'Only what the factory makes goes to ' : 'Sales orders go to ') + x.linked.companyName + (x.linked.portal && !x.linked.reached ? '. ' + (x.linked.problem || 'The Production Manager did not answer just now: it is tried again every five minutes.') : '') : 'Factory link removed', x.linked && x.linked.portal && !x.linked.reached ? 'warn' : undefined); }
    catch (err) { toast(err.message, 'warn'); }
    factoryCard(host, entityId, categories);
  });
}
// Admin → Settings → Deliveries: the drivers and their private links (a manager adds and changes them)
export async function driversCard(host, entityId, storeId) {
  const el = host.querySelector('#se-drivers'); if (!el) return;
  if (!storeId) { el.innerHTML = '<p class="muted">Add a store first.</p>'; return; }
  const body = { entityId, storeId, registerId: '' };
  let r;
  try { r = await auth.api('drivers', body, API.special); } catch (e) { el.innerHTML = `<p class="warn">${esc(e.message)}</p>`; return; }
  const list = r.drivers || [];
  el.innerHTML = `${list.length ? `<table class="tbl"><tbody>${list.map(x => `<tr class="${x.active ? '' : 'off'}"><td><strong>${esc(x.name)}</strong><div class="muted">${esc(x.phone || 'no number')}${x.active ? '' : ' · inactive'}</div></td>
      <td class="btn-row" style="margin:0">${x.link ? `<button class="btn ghost sm" data-drv="send" data-id="${esc(x.id)}">Send their link</button>` : ''}<button class="btn ghost sm" data-drv="edit" data-id="${esc(x.id)}">Edit</button><button class="btn ghost sm" data-drv="new" data-id="${esc(x.id)}">New link</button></td></tr>`).join('')}</tbody></table>` : '<p class="muted">No drivers yet.</p>'}
    <div class="card-actions"><button class="btn" data-drv="add">Add a driver</button></div>`;
  const send = (d, text) => { if (d.phone) window.open(whatsappUrl(d.phone, text), '_blank'); else navigator.clipboard.writeText(text).then(() => toast('No number: the link is copied.')).catch(() => {}); };
  const save = async (b, done) => { try { const x = await auth.api('driverSave', { ...b, ...body }, API.special); done && done(x); driversCard(host, entityId, storeId); return x; } catch (e) { toast(e.message, 'warn'); return null; } };
  if (el.dataset.wired) return;
  el.dataset.wired = '1';
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-drv]'); if (!b) return; e.preventDefault();
    const cur = (el._list || []).find(x => x.id === b.dataset.id);
    if (b.dataset.drv === 'add' || b.dataset.drv === 'edit') {
      openModal(cur ? 'Driver: ' + cur.name : 'New driver', row(field('Name', 'dv-name', { value: cur ? cur.name : '' }), field('Cell number', 'dv-phone', { value: cur ? cur.phone : '', inputmode: 'tel' })) + (cur ? `<label class="chk"><input type="checkbox" id="dv-active"${cur.active ? ' checked' : ''}> Active</label>` : ''), {
        okLabel: 'Save', onOk: async (w) => { const x = await save({ driverId: cur ? cur.id : '', name: val(w, 'dv-name'), phone: val(w, 'dv-phone'), active: cur ? w.querySelector('#dv-active').checked : true }); if (x && !cur) { toast('Driver added: send them their link'); send(x.driver, x.text); } return !!x; } });
    }
    if (b.dataset.drv === 'new' && cur && confirm('A new link for ' + cur.name + '? The old one stops working.')) { const x = await save({ driverId: cur.id, name: cur.name, phone: cur.phone, active: cur.active, newLink: true }); if (x) send(x.driver, x.text); }
    if (b.dataset.drv === 'send' && cur) { const x = await save({ driverId: cur.id, name: cur.name, phone: cur.phone, active: cur.active }); if (x) send(x.driver, x.text); }
  });
  el._list = list;
}
async function status(id, to) {
  const o = one(id); if (!o) return;
  const note = prompt((to === 'ready' ? 'Ready: ' : 'In production: ') + 'a note for the record (optional)', '') ; if (note === null) return;
  try {
    const r = await auth.api('status', { orderId: o.id, status: to, note, ...where() }, API.special);
    fresh(id, r);
    toast(o.docNo + ' is now ' + STATUS_LABEL[to].toLowerCase() + ' · send the customer an update');
    if (ctx.onChange) ctx.onChange(r);
  } catch (e) { toast(noLine(e), 'warn'); }
}

// ------------------------------------------------------------ book --
function book(id) {
  const o = one(id); if (!o) return;
  const dv = o.delivery || {}; const a = dv.address || o.customerSnapshot.address || {};
  let busy = false;
  const { wrap, close } = openModal('Book ' + o.docNo, `
    ${row(field('How', 'bk-kind', { type: 'select', value: dv.kind || 'deliver', options: [{ value: 'deliver', label: 'Deliver to the customer' }, { value: 'collect', label: 'Customer collects' }] }), field('Day', 'bk-date', { type: 'date', value: dv.date || o.expectedAt || today() }))}
    ${row(field('Time slot', 'bk-slot', { value: dv.slot || '', placeholder: 'e.g. 09:00–12:00' }), field('Driver', 'bk-driver', { value: dv.driverName || '' }))}
    <div id="bk-addr">${row(field('Street', 'bk-line1', { value: a.line1 || '' }), field('Suburb', 'bk-line2', { value: a.line2 || '' }))}${row(field('City', 'bk-city', { value: a.city || '' }), field('Postal code', 'bk-code', { value: a.code || '' }))}</div>
    ${row(field('Phone', 'bk-phone', { value: dv.phone || o.customerSnapshot.phone || '' }), field('Note', 'bk-note', { value: dv.note || '', placeholder: 'e.g. 3rd floor, no lift' }))}
    ${o.balanceCents > 0 ? `<p class="warn">${esc(money(o.balanceCents))} is still owed: it must be paid in full before the delivery or collection.</p>` : ''}`, { okLabel: 'Book', cancelLabel: 'Back', onOk: () => submit() });
  const live = () => { wrap.querySelector('#bk-addr').hidden = val(wrap, 'bk-kind') !== 'deliver'; };
  wrap.addEventListener('change', live); live();
  async function submit() {
    if (busy) return false; busy = true;
    try {
      const r = await auth.api('book', { orderId: o.id, kind: val(wrap, 'bk-kind'), date: val(wrap, 'bk-date'), slot: val(wrap, 'bk-slot'), driverName: val(wrap, 'bk-driver'), address: { line1: val(wrap, 'bk-line1'), line2: val(wrap, 'bk-line2'), city: val(wrap, 'bk-city'), code: val(wrap, 'bk-code') }, phone: val(wrap, 'bk-phone'), note: val(wrap, 'bk-note'), ...where() }, API.special);
      close(true); fresh(id, r);
      toast(o.docNo + ' booked for ' + niceDate(r.delivery.date) + ' · send the customer the booking');
      if (ctx.onChange) ctx.onChange(r);
      return true;
    } catch (e) { busy = false; toast(noLine(e), 'warn'); return false; }
  }
}

// --------------------------------------------------------- deliver --
function deliver(id) {
  const o = one(id); if (!o) return;
  const dd = d();
  if (dd.registerId && !dd.shiftOpen) return toast('The register is closed: open it under Register first.', 'warn');
  const kind = (o.delivery && o.delivery.kind) || 'collect';
  // over R 5 000 the tax invoice carries the address: asked now if the client has none on file (the booking's, when booked)
  const ca = o.customerSnapshot.address || {}, ask = o.status !== 'outForDelivery' && o.invoiceBy !== 'shopify' && !!dd.entity.vatRegistered && o.totalCents > 500000 && !String(ca.line1 || ca.city || '').trim();
  const ba = (o.delivery && o.delivery.address) || {};
  let busy = false;
  const { wrap, close } = openModal((kind === 'collect' ? 'Collected: ' : 'Delivered: ') + o.docNo, `
    <p class="muted">${esc(o.lines.map(l => l.qty + ' × ' + l.name).join(', '))} · paid in full ${esc(money(o.paidCents))}. ${o.invoiceBy === 'shopify' ? 'The tax invoice is Shopify order ' + esc((o.shopify || {}).name || '') + '.' : o.status === 'outForDelivery' ? 'The tax invoice (' + esc(o.completedDocNo || '') + ') was written at dispatch.' : 'The tax invoice is written now.'}</p>
    ${ask ? `<div class="card so-addr"><h3>${esc(o.customerSnapshot.name)}’s address</h3><p class="muted">Over R 5 000 the tax invoice carries it. Kept on the client.</p>
      ${row(field('Street', 'dn-a1', { value: ba.line1 || '' }), field('Suburb', 'dn-a2', { value: ba.line2 || '' }))}${field('City', 'dn-acity', { value: ba.city || '' })}</div>` : ''}
    ${row(field('Received by', 'dn-name', { value: o.customerSnapshot.name }), field('Note', 'dn-note', { placeholder: 'e.g. small scuff noted' }))}
    ${padHtml('dn-pad')}`, { okLabel: kind === 'collect' ? 'Hand over' : 'Delivered', cancelLabel: 'Back', onOk: () => submit() });
  const pad = wirePad(wrap.querySelector('#dn-pad'));
  async function submit() {
    if (busy) return false;
    if (ask) {
      const parts = { line1: val(wrap, 'dn-a1'), line2: val(wrap, 'dn-a2'), city: val(wrap, 'dn-acity') };
      if (!parts.line1 && !parts.city) { toast('Over R 5 000 the tax invoice needs ' + o.customerSnapshot.name + '’s address: the street or the city.', 'warn'); return false; }
      try { await saveAddress(o.customerId, parts); } catch (e) { toast(e.message, 'warn'); return false; }
    }
    if (pad.isEmpty() && !confirm('No signature. Hand over without one?')) return false;
    busy = true;
    try {
      const r = await auth.api('deliver', { orderId: o.id, saleId: newId('sos'), kind, signedBy: val(wrap, 'dn-name'), signature: pad.dataUrl(), note: val(wrap, 'dn-note'), ...where() }, API.special);
      close(true);
      const after = fresh(id, r);
      toast((kind === 'collect' ? 'Collected: ' : 'Delivered: ') + 'tax invoice ' + (r.sale ? r.sale.docNo : ''));
      if (ctx.onChange) ctx.onChange(r);
      if (r.sale) { openReceipt({ sale: r.sale, lines: r.lines, payments: r.payments, vouchersSold: [], entity: dd.entity, store: dd.store, settings: dd.settings, copy: !!r.again }); const b = document.createElement('button'); b.className = 'btn'; b.innerHTML = icon('printer') + ' Delivery note'; b.addEventListener('click', () => openReceipt(docOf({ ...after, completedDocNo: r.sale.docNo }, 'delivery'))); const acts = document.querySelector('#modal .rc-acts'); if (acts) acts.insertBefore(b, acts.firstChild); }
      return true;
    } catch (e) { busy = false; toast(noLine(e), 'warn'); return false; }
  }
}

// an EFT or QR on the bank statement, confirmed by a manager (or with one's PIN); or marked not received
async function bankPayment(id, paymentId, confirm) {
  const o = one(id); if (!o || !paymentId) return;
  const h = (o.history || []).find(x => x.paymentId === paymentId) || {};
  const { wrap } = openModal(confirm ? 'Confirm the bank payment' : 'Payment not received', `<p>${esc(money(h.amountCents || 0))} by ${esc(METHOD[(h.methods || [])[0]] || 'EFT')}${h.ref ? ' · ' + esc(h.ref) : ''} on ${esc(o.docNo)}, recorded ${esc(niceDate(h.at))} by ${esc(h.byName || '')}.</p>
    ${confirm ? `<p class="muted">Confirm only once it shows on the bank statement. The order counts it paid from now.</p>${field('Bank reference (optional)', 'bk-ref', { placeholder: 'as on the statement' })}` : `<p class="muted">The order will owe this amount again.</p>${field('Why', 'bk-reason', { placeholder: 'e.g. never arrived, wrong amount' })}`}`, {
    okLabel: confirm ? 'Confirm: it is in the bank' : 'Mark not received', onOk: async (w) => {
      const body = { paymentId, bankRef: val(w, 'bk-ref'), reason: val(w, 'bk-reason'), ...where() };
      const action = confirm ? 'confirmPayment' : 'voidPayment';
      try {
        let r;
        try { r = await auth.api(action, body, API.special); }
        catch (e) {
          if (e.status === 403 && /PIN/.test(e.message)) { const a = await auth.requireOverride({ minRole: 'manager', action: 'specialOrder', details: { docNo: o.docNo, paymentId, amountCents: h.amountCents }, text: e.message }); r = await auth.api(action, { ...body, approvalToken: a.token }, API.special); }
          else throw e;
        }
        const after = fresh(id, r);
        toast(confirm ? money(h.amountCents) + ' confirmed on ' + o.docNo + (after.status === 'depositPaid' && o.status === 'quoted' ? ' · deposit paid' : '') : money(h.amountCents) + ' marked not received on ' + o.docNo);
        if (ctx.onChange) ctx.onChange(r);
        return true;
      } catch (e) { toast(noLine(e), 'warn'); return false; }
    } });
  return wrap;
}

async function urgent(id) {
  const o = one(id); if (!o) return;
  try { const r = await auth.api('urgent', { orderId: o.id, urgent: !isUrgent(o), ...where() }, API.special); fresh(id, r); toast(o.docNo + (r.order.urgent ? ' is urgent' : ' is no longer urgent')); if (ctx.onChange) ctx.onChange(r); }
  catch (e) { toast(noLine(e), 'warn'); }
}

// ---------------------------------------------------------- dispatch --
// the client's own choice of day, confirmed as it stands
async function confirmDay(id) {
  const o = one(id); if (!o || !o.delivery) return;
  const dv = o.delivery;
  try {
    const r = await auth.api('book', { orderId: o.id, kind: dv.kind, date: dv.date, slot: dv.slot, driverName: dv.driverName || '', address: dv.address || {}, phone: dv.phone || '', note: dv.note || '', ...where() }, API.special);
    fresh(id, r); toast(o.docNo + ' confirmed for ' + niceDate(dv.date) + ' · send the client the update');
    if (ctx.onChange) ctx.onChange(r);
  } catch (e) { toast(noLine(e), 'warn'); }
}
// given to a driver: the tax invoice is written now; the driver marks it delivered on their own page
async function dispatch(id) {
  const o = one(id); if (!o) return;
  const dd = d();
  if (dd.registerId && !dd.shiftOpen) return toast('The register is closed: open it under Register first.', 'warn');
  let drivers = [];
  try { drivers = ((await auth.api('drivers', where(), API.special)).drivers || []).filter(x => x.active); } catch (e) { return toast(noLine(e), 'warn'); }
  if (!drivers.length) return toast('Add a driver first: Admin → Settings → Deliveries.', 'warn');
  const dv = o.delivery || {};
  let busy = false;
  openModal('Dispatch ' + o.docNo, `<p class="muted">${esc(o.lines.map(l => l.qty + ' × ' + l.name).join(', '))} · paid in full. ${esc(niceDate(dv.date))}${dv.slot ? ' · ' + esc(dv.slot) : ''} · ${esc(addr(dv.address))}</p>
    ${field('Driver', 'dp-driver', { type: 'select', value: drivers[0].id, options: drivers.map(x => ({ value: x.id, label: x.name + (x.phone ? ' · ' + x.phone : '') })) })}
    <p class="muted">${o.invoiceBy === 'shopify' ? 'The tax invoice is Shopify order ' + esc((o.shopify || {}).name || '') + ': the POS writes none.' : o.status === 'outForDelivery' ? 'Already invoiced (' + esc(o.completedDocNo || '') + '): only the driver changes.' : 'The tax invoice is written now.'} The order shows on the driver’s page; they tell the client they are on the way, and the client signs on their phone.</p>`, {
    okLabel: o.status === 'outForDelivery' || o.invoiceBy === 'shopify' ? 'Give to this driver' : 'Dispatch and invoice', cancelLabel: 'Back', onOk: async (w) => {
      if (busy) return false; busy = true;
      try {
        const r = await auth.api('dispatch', { orderId: o.id, driverId: val(w, 'dp-driver'), saleId: newId('sos'), ...where() }, API.special);
        fresh(id, r);
        toast(o.docNo + ' is out for delivery' + (r.again ? ' with the new driver' : ' · tax invoice ' + (r.sale ? r.sale.docNo : r.order.completedDocNo || '')));
        if (ctx.onChange) ctx.onChange(r);
        if (r.sale) openReceipt({ sale: r.sale, lines: r.lines, payments: r.payments, vouchersSold: [], entity: dd.entity, store: dd.store, settings: dd.settings });
        return true;
      } catch (e) { busy = false; toast(noLine(e), 'warn'); return false; }
    } });
}

// ---------------------------------------------------------- cancel --
function cancel(id) {
  const o = one(id); if (!o) return;
  const dd = d();
  const started = /^(inProduction|ready)$/.test(o.status);
  const methods = ['cash', 'card', 'eft', 'storeCredit'].filter(k => (dd.store.paymentMethods || ['cash', 'card']).includes(k) || k === 'storeCredit');
  let busy = false;
  const { wrap, close } = openModal('Cancel ' + o.docNo, `
    ${row(field('Why', 'sc-kind', { type: 'select', value: 'customer', options: CANCEL_KINDS.map(k => ({ value: k[0], label: k[1] })) }), field('Note', 'sc-reason', { placeholder: 'optional' }))}
    ${row(field('Cancellation fee (R)', 'sc-fee', { value: randsOf(started ? Math.min(o.depositCents, o.paidCents) : 0), inputmode: 'decimal' }), field('Refund by', 'sc-method', { type: 'select', value: methods[0], options: methods.map(k => ({ value: k, label: METHOD[k] })) }))}
    <div class="card lb-sched" id="sc-break"></div>
    <p class="muted">${started ? 'Production has started: the deposit covers the work and materials spent (the customer signed this off).' : 'Production has not started: no fee, everything paid goes back.'} A manager’s PIN.</p>`, { okLabel: 'Cancel the order', cancelLabel: 'Back', onOk: () => submit() });
  const show = () => { const kind = val(wrap, 'sc-kind'); let fee = kind === 'store' || !started ? 0 : Math.min(o.paidCents, centsOf(val(wrap, 'sc-fee'))); wrap.querySelector('#sc-fee').disabled = kind === 'store' || !started; const refund = o.paidCents - fee; wrap.querySelector('#sc-break').innerHTML = [['Paid in', money(o.paidCents)], ['Fee', money(fee)], ['To refund', money(refund)]].map((r, i, a) => `<div class="x-row${i === a.length - 1 ? ' tot' : ''}"><span>${esc(r[0])}</span><strong>${esc(r[1])}</strong></div>`).join(''); wrap.querySelector('#sc-method').closest('.fld-row').hidden = refund <= 0; return { fee, refund }; };
  wrap.addEventListener('input', show); wrap.addEventListener('change', show); show();
  async function submit() {
    if (busy) return false;
    const { fee, refund } = show(); const kind = val(wrap, 'sc-kind');
    const refunds = refund > 0 ? [{ method: val(wrap, 'sc-method'), amountCents: refund, ref: '' }] : [];
    const body = { orderId: o.id, kind, reason: val(wrap, 'sc-reason'), feeCents: fee, refunds, ...where() };
    busy = true;
    try {
      let r;
      try { r = await auth.api('cancel', body, API.special); }
      catch (e) {
        if (e.status === 403 && /PIN/.test(e.message)) { const a = await auth.requireOverride({ minRole: 'manager', action: 'specialOrder', details: { docNo: o.docNo, kind, refundCents: refund, feeCents: fee }, text: e.message }); r = await auth.api('cancel', { ...body, approvalToken: a.token }, API.special); }
        else throw e;
      }
      close(true);
      const after = fresh(id, r);
      toast(o.docNo + ' cancelled · refund ' + money(refund) + (fee ? ' · fee ' + money(fee) : ''));
      openReceipt(docOf(after, 'cancel'));
      if (ctx.onChange) ctx.onChange(r);
      return true;
    } catch (e) { busy = false; toast(e.message, 'warn'); return false; }
  }
}
