// Retail POS — Sales → Service: the customer service desk. The delivery schedule by day, for everyone to see; and
// the log of every follow-up and complaint, written down against the order with the date, the time and the
// person's own name. A complaint stays open until someone says how it was sorted out; any note can carry the day
// to follow up. The summary shows what goes wrong most. The server (pos-service) keeps and hands out the notes.
import { API } from './config.js';
import * as auth from './auth.js';
import { esc, toast, field, row, val, openModal, niceDate, niceTime, empty } from './ui.js';
import { icon } from './icons.js';
import { xlsxBytes, XLSX_TYPE } from './xlsx.js';
import { download } from './csv.js';

let ctx = { repaint() {}, data: () => ({}) };
export function setContext(c) { ctx = { ...ctx, ...c }; }
const d = () => ctx.data();
const where = () => auth.session.device ? auth.deviceBody() : { entityId: d().entity.id, storeId: d().store.id, registerId: '' };
const today = () => new Date(Date.now() + 2 * 3600000).toISOString().slice(0, 10);
const addDays = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);

export const KINDS = [{ value: 'followup', label: 'Follow-up' }, { value: 'complaint', label: 'Complaint' }, { value: 'query', label: 'Query' }, { value: 'compliment', label: 'Compliment' }];
const HOW = ['Call', 'WhatsApp', 'Email', 'In person', 'Other'];
const REASONS = ['Late delivery', 'Damaged or faulty', 'Wrong item or size', 'Fabric or colour', 'Poor communication', 'Driver or delivery', 'Price or payment', 'Other'];
const kindLabel = (k) => (KINDS.find(x => x.value === k) || KINDS[0]).label;

export const sv = { tab: 'schedule', notes: [], loadedFor: '', busy: false, months: 3, kind: '', q: '', error: '' };
const isDue = (n) => n.status === 'open' && !!n.followUpOn && n.followUpOn <= today();
const daysSince = (iso) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 86400000));
const hit = (n) => { const q = sv.q.trim().toLowerCase(); return !q || [n.docNo, n.customerName, n.phone, n.what, n.text, n.reason, n.byName, n.resolution, n.factory].some(v => String(v || '').toLowerCase().includes(q)); };
const waDigits = (p) => { let x = String(p || '').replace(/\D/g, ''); if (x.startsWith('0')) x = '27' + x.slice(1); return x; };

// the notes come from the server: when the tab opens, on Refresh, and after each change made here
export async function ensure(force) {
  const dd = d(); if (!dd.entity || !dd.store) return;
  const key = dd.entity.id + '|' + sv.months;
  if (sv.busy || (!force && sv.loadedFor === key)) return;
  sv.busy = true; sv.error = '';
  try { const r = await auth.api('list', { months: sv.months, ...where() }, API.service); sv.notes = r.notes || []; sv.loadedFor = key; }
  catch (e) { sv.error = e.message; sv.loadedFor = key; }
  sv.busy = false; ctx.repaint();
}
const fresh = (note) => { const i = sv.notes.findIndex(x => x.id === note.id); if (i >= 0) sv.notes[i] = { ...sv.notes[i], ...note }; else sv.notes.unshift(note); sv.notes.sort((a, b) => String(b.at).localeCompare(String(a.at))); };

// ------------------------------------------------------------ schedule --
// every booked delivery and collection, by day: what is overdue, today, tomorrow and the two weeks ahead
function scheduleHtml() {
  const dd = d(), now = today();
  const orders = (dd.specials || []).filter(o => o.delivery && o.delivery.date && !['cancelled', 'quoted'].includes(o.status));
  const live = orders.filter(o => !/^(delivered|collected)$/.test(o.status));
  const done = orders.filter(o => /^(delivered|collected)$/.test(o.status) && String(o.completedAt || '').slice(0, 10) >= addDays(now, -7));
  const unbooked = (dd.specials || []).filter(o => o.status === 'ready' && !o.delivery).length;
  const byDay = {}; live.forEach(o => { (byDay[o.delivery.date] = byDay[o.delivery.date] || []).push(o); });
  const days = Object.keys(byDay).sort();
  const dayName = (iso) => iso === now ? 'Today' : iso === addDays(now, 1) ? 'Tomorrow' : new Date(iso + 'T12:00:00Z').toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'short' });
  const notesOn = (o) => sv.notes.filter(n => n.orderId === o.id);
  const state = (o) => { const dv = o.delivery; return o.status === 'outForDelivery' ? (dv.issue ? '<span class="chip late">problem</span>' : `<span class="chip prod">out · ${esc(dv.driverName || 'driver')}</span>`) : /^(delivered|collected)$/.test(o.status) ? `<span class="chip ok">${esc(o.status)}</span>` : dv.confirmed ? '<span class="chip ok">confirmed</span>' : dv.requested ? '<span class="chip">client chose: confirm</span>' : '<span class="chip">booked</span>'; };
  const tr = (o) => { const dv = o.delivery, cs = o.customerSnapshot || {}, mine = notesOn(o), open = mine.filter(n => n.status === 'open').length;
    return `<tr><td class="nowrap"><strong>${esc(dv.slot || 'Any time')}</strong><div class="muted">${dv.kind === 'collect' ? 'collection' : 'delivery'}</div></td>
      <td><strong>${esc(o.docNo)}</strong><div class="muted">${(o.lines || []).filter(l => !l.delivery).slice(0, 3).map(l => esc(l.qty + ' × ' + l.name)).join('<br>')}</div></td>
      <td>${esc(cs.name || '—')}${cs.phone ? `<div class="muted">${esc(cs.phone)}</div>` : ''}</td>
      <td>${dv.kind === 'collect' ? '<span class="muted">at the shop</span>' : esc(dv.address || '')}${dv.note ? `<div class="muted">${esc(dv.note)}</div>` : ''}</td>
      <td>${state(o)}${mine.length ? ` <span class="chip${open ? ' late' : ''}">${mine.length} note${mine.length === 1 ? '' : 's'}${open ? ' · ' + open + ' open' : ''}</span>` : ''}</td>
      <td class="btn-row" style="margin:0"><button class="btn ghost sm" data-act="sv-note" data-id="${esc(o.id)}" data-coll="specialOrders">${icon('user')} Service note</button><button class="btn ghost sm" data-act="so-open" data-id="${esc(o.id)}">Open</button></td></tr>`; };
  const block = (title, list, cls) => `<div class="card sv-day${cls ? ' ' + cls : ''}"><h3>${esc(title)} <span class="chip">${list.length}</span></h3><div style="overflow:auto"><table class="tbl"><tbody>${list.sort((a, b) => String(a.delivery.slot || '').localeCompare(String(b.delivery.slot || ''))).map(tr).join('')}</tbody></table></div></div>`;
  const overdue = days.filter(x => x < now), ahead = days.filter(x => x >= now);
  return `<p class="muted">Every delivery and collection that is booked, by day, for the whole team. Booking, dispatch and handing over are done on To do and Sales orders.${unbooked ? ` <strong>${unbooked} order${unbooked === 1 ? ' is' : 's are'} ready and not booked yet</strong> (see To do).` : ''}</p>
    ${overdue.length ? block('Overdue: the day has passed', overdue.flatMap(x => byDay[x]), 'late') : ''}
    ${ahead.length ? ahead.map(x => block(dayName(x) + (x === now || x === addDays(now, 1) ? ' · ' + niceDate(x) : ''), byDay[x])).join('') : (overdue.length ? '' : empty('Nothing booked', 'Deliveries and collections show here once a day is booked on an order.'))}
    ${done.length ? `<div class="card sv-day"><h3>Delivered or collected this week <span class="chip">${done.length}</span></h3><div style="overflow:auto"><table class="tbl"><tbody>${done.sort((a, b) => String(b.completedAt).localeCompare(String(a.completedAt))).map(tr).join('')}</tbody></table></div></div>` : ''}`;
}

// --------------------------------------------------------------- notes --
function noteCard(n) {
  const open = n.status === 'open', due = isDue(n), wa = waDigits(n.phone), mgr = auth.atLeast('manager');
  return `<div class="card sv-note${open ? (n.kind === 'complaint' ? ' complaint' : ' due') : ''}" data-note="${esc(n.id)}">
    <div class="sv-top"><span class="chip sv-k-${esc(n.kind)}">${esc(kindLabel(n.kind))}</span>${n.reason ? `<span class="chip late">${esc(n.reason)}</span>` : ''}
      ${open && n.kind === 'complaint' ? `<span class="chip late">open ${daysSince(n.at)} day${daysSince(n.at) === 1 ? '' : 's'}</span>` : ''}
      ${open && n.followUpOn ? `<span class="chip${due ? ' late' : ''}">${due ? 'follow up now · ' : 'follow up '}${esc(niceDate(n.followUpOn))}</span>` : ''}
      ${n.status === 'done' ? `<span class="chip ok">${n.kind === 'complaint' ? 'resolved' : 'done'}</span>` : ''}
      <span class="muted sv-when">${esc(niceDate(n.at))} ${esc(niceTime(n.at))} · ${esc(n.byName || '')}${n.how ? ' · ' + esc(n.how) : ''}</span></div>
    <div class="sv-order"><strong>${n.docNo ? esc(n.docNo) : 'No order'}</strong>${n.what ? ' · ' + esc(n.what) : ''}</div>
    <div class="muted">${esc(n.customerName || '')}${n.phone ? ' · ' + esc(n.phone) : ''}${n.factory ? ' · made at ' + esc(n.factory) : ''}</div>
    <p class="sv-text">${esc(n.text || '')}</p>
    ${n.status === 'done' ? `<p class="sv-done"><strong>${n.kind === 'complaint' ? 'How it was sorted out' : 'Done'}:</strong> ${esc(n.resolution || '')}<br><span class="muted">${esc(niceDate(n.resolvedAt))} ${esc(niceTime(n.resolvedAt))} · ${esc(n.resolvedByName || '')}</span></p>` : ''}
    <div class="btn-row">${open ? `<button class="btn primary sm" data-act="sv-resolve" data-id="${esc(n.id)}">${n.kind === 'complaint' ? 'Resolved' : 'Done'}</button>` : n.status === 'done' ? `<button class="btn ghost sm" data-act="sv-reopen" data-id="${esc(n.id)}">Open again</button>` : ''}
      <button class="btn ghost sm" data-act="sv-again" data-id="${esc(n.id)}">Add a note</button>
      ${n.orderId && n.orderColl === 'specialOrders' ? `<button class="btn ghost sm" data-act="so-open" data-id="${esc(n.orderId)}">Open the order</button>` : ''}
      ${wa ? `<a class="btn ghost sm" href="https://wa.me/${esc(wa)}" target="_blank" rel="noopener">WhatsApp</a>` : ''}
      ${mgr ? `<button class="btn ghost sm" data-act="sv-remove" data-id="${esc(n.id)}" title="Delete a mistake">Delete</button>` : ''}</div></div>`;
}
function openHtml() {
  const rows = sv.notes.filter(n => n.status === 'open' && hit(n)).sort((a, b) => (isDue(b) ? 1 : 0) - (isDue(a) ? 1 : 0) || String(a.at).localeCompare(String(b.at)));
  return `<p class="muted">Complaints that are not sorted out yet, and notes with a day to follow up. The oldest are first; a follow-up that is due is at the top.</p>
    ${rows.length ? rows.map(noteCard).join('') : empty(sv.q ? 'Nothing open matches' : 'Nothing open', sv.q ? '' : 'Every complaint is resolved and no follow-up is waiting.')}`;
}
function allHtml() {
  const rows = sv.notes.filter(n => (!sv.kind || n.kind === sv.kind) && hit(n));
  return `<div class="btn-row sv-kinds"><button class="btn ${sv.kind ? 'ghost' : 'primary'} sm" data-act="sv-kind" data-id="">Everything</button>${KINDS.map(k => `<button class="btn ${sv.kind === k.value ? 'primary' : 'ghost'} sm" data-act="sv-kind" data-id="${k.value}">${esc(k.label)}</button>`).join('')}</div>
    ${rows.length ? rows.slice(0, 200).map(noteCard).join('') + (rows.length > 200 ? `<p class="muted">The newest 200 of ${rows.length}: search to narrow it, or export for all.</p>` : '') : empty(sv.q || sv.kind ? 'No notes match' : 'No notes yet', sv.q || sv.kind ? '' : 'Press Log a note each time you speak to a client.')}`;
}
function summaryHtml() {
  const since = Date.now() - sv.months * 30.5 * 86400000;
  const rows = sv.notes.filter(n => Date.parse(n.at) >= since), complaints = rows.filter(n => n.kind === 'complaint');
  const count = (list, keyOf) => { const m = {}; list.forEach(n => { const k = keyOf(n) || 'Not said'; m[k] = (m[k] || 0) + 1; }); return Object.entries(m).sort((a, b) => b[1] - a[1]); };
  const bars = (pairs) => { const max = pairs.reduce((m, p) => Math.max(m, p[1]), 1); return pairs.length ? pairs.map(p => `<div class="sv-bar"><span>${esc(p[0])}</span><i><b style="width:${Math.round(p[1] / max * 100)}%"></b></i><strong>${p[1]}</strong></div>`).join('') : '<p class="muted">None in this period.</p>'; };
  const resolved = complaints.filter(n => n.status === 'done' && n.resolvedAt);
  const avg = resolved.length ? resolved.reduce((s, n) => s + Math.max(0, (Date.parse(n.resolvedAt) - Date.parse(n.at)) / 86400000), 0) / resolved.length : null;
  const openNow = sv.notes.filter(n => n.kind === 'complaint' && n.status === 'open').length;
  const repeat = count(complaints, n => n.customerName || n.phone).filter(p => p[1] > 1 && p[0] !== 'Not said');
  const tile = (label, value, cls) => `<div class="sv-tile${cls ? ' ' + cls : ''}"><span>${esc(label)}</span><strong>${esc(String(value))}</strong></div>`;
  const card = (title, inner) => `<div class="card"><h3>${esc(title)}</h3>${inner}</div>`;
  return `<div class="sv-tiles">${tile('Notes', rows.length)}${tile('Complaints', complaints.length, complaints.length ? 'bad' : '')}${tile('Still open now', openNow, openNow ? 'bad' : 'good')}${tile('Days to resolve', avg == null ? '—' : Math.round(avg * 10) / 10)}${tile('Compliments', rows.filter(n => n.kind === 'compliment').length, 'good')}</div>
    ${card('Complaints by reason', bars(count(complaints, n => n.reason)))}
    ${card('Complaints by where it was made', bars(count(complaints, n => n.factory || 'Not sent to a factory / no order')))}
    ${card('Notes by type', bars(count(rows, n => kindLabel(n.kind))))}
    ${card('Who logged them', bars(count(rows, n => n.byName)))}
    ${repeat.length ? card('Clients with more than one complaint', bars(repeat)) : ''}`;
}

export function serviceHtml() {
  const dd = d();
  if (!dd.store) return `<div class="page-head"><h1>Service</h1></div><div class="card muted">Pick a store first.</div>`;
  const open = sv.notes.filter(n => n.status === 'open'), dueN = open.filter(isDue).length;
  const tab = (key, label) => `<button class="subtab${sv.tab === key ? ' on' : ''}" data-act="sv-tab" data-id="${key}">${label}</button>`;
  const body = sv.tab === 'schedule' ? scheduleHtml() : sv.error ? `<div class="card"><p class="warn">${esc(sv.error)}</p></div>` : sv.busy && !sv.notes.length ? '<div class="card muted">Loading the notes…</div>' : sv.tab === 'open' ? openHtml() : sv.tab === 'all' ? allHtml() : summaryHtml();
  return `<div class="page-head"><h1>Service</h1><p class="sub">${open.length} open${dueN ? ' · ' + dueN + ' to follow up now' : ''} · every follow-up and complaint on the record, for the whole team</p>
      <div class="btn-row" style="margin:0"><button class="btn primary" data-act="sv-add">${icon('user')} Log a note</button><button class="btn ghost sm" data-act="sv-refresh"${sv.busy ? ' disabled' : ''}>${icon('refresh')} Refresh</button><button class="btn ghost sm" data-act="sv-export">Export to Excel</button></div></div>
    <div class="subnav">${tab('schedule', 'Delivery schedule')}${tab('open', 'Open (' + open.length + ')')}${tab('all', 'All notes (' + sv.notes.length + ')')}${tab('summary', 'Summary')}</div>
    ${sv.tab === 'schedule' ? '' : `<div class="toolbar">${sv.tab === 'summary' ? '' : `<input id="sv-q" class="search" type="search" placeholder="Search: order number, client, what was said…" value="${esc(sv.q)}">`}<select id="sv-months" title="How far back the notes are read"><option value="1"${sv.months === 1 ? ' selected' : ''}>Last month</option><option value="3"${sv.months === 3 ? ' selected' : ''}>Last 3 months</option><option value="12"${sv.months === 12 ? ' selected' : ''}>Last 12 months</option></select></div>`}
    ${body}`;
}
export function onInput(id, value) { if (id === 'sv-q') { sv.q = value; ctx.repaint(); } }
export function onChange(e) { if (e.target.id === 'sv-months') { sv.months = Number(e.target.value) || 3; ensure(true); } }

// ---------------------------------------------------------------- form --
const ordersForPick = () => { const dd = d(); return [...(dd.specials || []).map(o => ({ o, coll: 'specialOrders' })), ...(dd.salesOrders || []).map(o => ({ o, coll: 'salesOrders' }))]; };
const orderLine = (o) => `<strong>${esc(o.docNo || '')}</strong> · ${esc(((o.customerSnapshot || {}).name) || '')} · ${(o.lines || []).filter(l => !l.delivery).slice(0, 2).map(l => esc(l.qty + ' × ' + l.name)).join(', ')}`;
// the form: opened bare (Log a note), from an order (its button), or from a note (Add a note: same order, same client)
export function openNote(pre = {}) {
  const dd = d(); if (!dd.store) return toast('Pick a store first.', 'warn');
  let picked = pre.orderId ? (ordersForPick().find(x => x.o.id === pre.orderId && x.coll === pre.coll) || null) : null;
  const now = new Date(); now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  const earlier = (id) => { const mine = sv.notes.filter(n => n.orderId === id); return mine.length ? `<div class="sv-earlier"><span class="muted">Earlier notes on this order (${mine.length})</span>${mine.slice(0, 6).map(n => `<p><strong>${esc(kindLabel(n.kind))}</strong> <span class="muted">${esc(niceDate(n.at))} ${esc(niceTime(n.at))} · ${esc(n.byName || '')}${n.status === 'open' ? ' · open' : ''}</span><br>${esc(n.text || '')}</p>`).join('')}</div>` : ''; };
  const orderBox = () => picked ? `<div class="sv-picked"><div>${orderLine(picked.o)}</div><button class="btn ghost sm" type="button" data-sv="change">Change</button></div>${earlier(picked.o.id)}`
    : `<input id="sv-order-q" type="search" placeholder="Type the order number or the client’s name…" autocomplete="off"><div id="sv-order-hits"></div><p class="muted" style="margin:.3rem 0 0">No order (a general call)? Leave this empty and fill in the client below.</p>`;
  const { wrap } = openModal('Service note', `<p class="muted">Kept on the record with your name. Everyone at ${esc((dd.entity || {}).tradingName || 'the company')} can see it.</p>
    ${field('What kind', 'sv-kind', { type: 'select', value: pre.kind || 'followup', options: KINDS })}
    <div class="fld"><span>Order</span><div id="sv-order-box">${orderBox()}</div></div>
    ${row(field('Client', 'sv-customer', { value: pre.customerName || (picked ? (picked.o.customerSnapshot || {}).name || '' : '') }), field('Phone', 'sv-phone', { value: pre.phone || (picked ? (picked.o.customerSnapshot || {}).phone || '' : '') }))}
    ${row(field('When', 'sv-when', { type: 'datetime-local', value: now.toISOString().slice(0, 16) }), field('How', 'sv-how', { type: 'select', value: 'Call', options: HOW.map(h => ({ value: h, label: h })) }))}
    <div id="sv-reason-row"${(pre.kind || 'followup') === 'complaint' ? '' : ' hidden'}>${field('What the complaint is about', 'sv-reason', { type: 'select', value: REASONS[0], options: REASONS.map(h => ({ value: h, label: h })) })}</div>
    ${field('What was said, and what you told the client', 'sv-text', { type: 'textarea', rows: 4, placeholder: 'e.g. Called to say the enclosure is ready Friday. Client asked for delivery after 2pm.' })}
    ${field('Follow up again on (leave empty if nothing more to do)', 'sv-next', { type: 'date' })}`, {
    okLabel: 'Save note', onOk: async (w) => {
      const text = val(w, 'sv-text'); if (!text) { toast('Write what was said.', 'warn'); return false; }
      const customerName = val(w, 'sv-customer'); if (!picked && !customerName) { toast('Pick the order, or type the client’s name.', 'warn'); return false; }
      const whenRaw = val(w, 'sv-when'), at = whenRaw && !isNaN(new Date(whenRaw).getTime()) ? new Date(whenRaw).toISOString() : '';
      try {
        const r = await auth.api('add', { kind: val(w, 'sv-kind'), text, at, how: val(w, 'sv-how'), reason: val(w, 'sv-reason'), followUpOn: val(w, 'sv-next'), orderColl: picked ? picked.coll : '', orderId: picked ? picked.o.id : '', customerName, phone: val(w, 'sv-phone'), ...where() }, API.service);
        fresh(r.note);
        toast(r.note.kind === 'complaint' ? 'Complaint logged: it stays open until someone marks it resolved' : 'Note saved' + (r.note.followUpOn ? ': follow up on ' + niceDate(r.note.followUpOn) : ''));
        ctx.repaint(); return true;
      } catch (e) { toast(e.message, 'warn'); return false; }
    } });
  const paintOrder = () => { wrap.querySelector('#sv-order-box').innerHTML = orderBox(); };
  wrap.addEventListener('change', (e) => { if (e.target.id === 'sv-kind') wrap.querySelector('#sv-reason-row').hidden = e.target.value !== 'complaint'; });
  wrap.addEventListener('input', (e) => {
    if (e.target.id !== 'sv-order-q') return;
    const q = e.target.value.trim().toLowerCase(), host = wrap.querySelector('#sv-order-hits');
    if (q.length < 2) { host.innerHTML = ''; return; }
    const hits = ordersForPick().filter(x => [x.o.docNo, (x.o.customerSnapshot || {}).name, (x.o.customerSnapshot || {}).phone, (x.o.shopify || {}).name, ...(x.o.lines || []).map(l => l.name)].some(v => String(v || '').toLowerCase().includes(q)))
      .sort((a, b) => String(b.o.createdAt || '').localeCompare(String(a.o.createdAt || ''))).slice(0, 8);
    host.innerHTML = hits.length ? hits.map(x => `<button class="sv-hit" type="button" data-sv="pick" data-id="${esc(x.o.id)}" data-coll="${x.coll}">${orderLine(x.o)}</button>`).join('') : '<p class="muted" style="margin:.3rem 0 0">No order matches. Save it without an order and type the client below.</p>';
  });
  wrap.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sv]'); if (!b) return;
    if (b.dataset.sv === 'change') { picked = null; paintOrder(); return; }
    if (b.dataset.sv === 'pick') {
      picked = ordersForPick().find(x => x.o.id === b.dataset.id && x.coll === b.dataset.coll) || null;
      const cs = (picked && picked.o.customerSnapshot) || {}, c = wrap.querySelector('#sv-customer'), p = wrap.querySelector('#sv-phone');
      if (c && !c.value.trim()) c.value = cs.name || ''; if (p && !p.value.trim()) p.value = cs.phone || '';
      paintOrder();
    }
  });
}

function resolve(n) {
  openModal(n.kind === 'complaint' ? 'How was it sorted out?' : 'What was done?', `<p class="muted">${esc(n.docNo || n.customerName || '')}: kept on the record with your name.</p>${field(n.kind === 'complaint' ? 'What was done for the client' : 'What was done', 'sv-res', { type: 'textarea', rows: 3 })}`, {
    okLabel: n.kind === 'complaint' ? 'Resolved' : 'Done', onOk: async (w) => {
      const resolution = val(w, 'sv-res'); if (!resolution) { toast('Write a few words on what was done, so the next person knows.', 'warn'); return false; }
      try { const r = await auth.api('resolve', { noteId: n.id, resolution, ...where() }, API.service); fresh(r.note); toast(n.kind === 'complaint' ? 'Complaint resolved' : 'Done'); ctx.repaint(); return true; }
      catch (e) { toast(e.message, 'warn'); return false; }
    } });
}

function exportNotes() {
  if (!sv.notes.length) return toast('No service notes to export yet.', 'warn');
  const b = (v) => ({ v, s: 'b' });
  const head = ['Date', 'Time', 'Type', 'About', 'How', 'Order', 'Items', 'Client', 'Phone', 'Made at', 'Note', 'Logged by', 'Status', 'Follow up on', 'Resolved on', 'Resolved by', 'How it was sorted out', 'Days to resolve'];
  const rows = [head.map(b), ...sv.notes.map(n => [niceDate(n.at), niceTime(n.at), kindLabel(n.kind), n.reason || '', n.how || '', n.docNo || '', n.what || '', n.customerName || '', n.phone || '', n.factory || '', n.text || '', n.byName || '',
    n.status === 'open' ? 'Open' : n.status === 'done' ? (n.kind === 'complaint' ? 'Resolved' : 'Done') : '', n.followUpOn ? niceDate(n.followUpOn) : '', n.resolvedAt ? niceDate(n.resolvedAt) : '', n.resolvedByName || '', n.resolution || '',
    n.status === 'done' && n.resolvedAt ? Math.round(Math.max(0, (Date.parse(n.resolvedAt) - Date.parse(n.at)) / 86400000) * 10) / 10 : ''])];
  download(xlsxBytes({ sheet: 'Service notes', rows, widths: [12, 8, 12, 20, 10, 22, 40, 24, 15, 20, 70, 14, 10, 12, 12, 14, 50, 10] }), 'Service notes ' + ((d().entity || {}).tradingName || '') + ' ' + today() + '.xlsx', XLSX_TYPE);
  toast(sv.notes.length + ' note' + (sv.notes.length === 1 ? '' : 's') + ' saved to Excel');
}

// ------------------------------------------------------------ actions --
export async function action(act, b) {
  const id = b.dataset.id;
  if (act === 'sv-tab') { sv.tab = id; ctx.repaint(); if (id !== 'schedule') ensure(); return; }
  if (act === 'sv-kind') { sv.kind = id || ''; return ctx.repaint(); }
  if (act === 'sv-refresh') return ensure(true);
  if (act === 'sv-export') return exportNotes();
  if (act === 'sv-add') return openNote();
  if (act === 'sv-note') return openNote({ orderId: id, coll: b.dataset.coll || 'specialOrders' });
  const n = sv.notes.find(x => x.id === id); if (!n) return;
  if (act === 'sv-again') return openNote({ orderId: n.orderId, coll: n.orderColl, customerName: n.customerName, phone: n.phone });
  if (act === 'sv-resolve') return resolve(n);
  if (act === 'sv-reopen') {
    try { const r = await auth.api('reopen', { noteId: n.id, ...where() }, API.service); fresh(r.note); toast('Open again'); ctx.repaint(); } catch (e) { toast(e.message, 'warn'); }
    return;
  }
  if (act === 'sv-remove') {
    if (!confirm('Delete this note for good? The record is there to learn from: delete only a mistake.')) return;
    try { await auth.api('remove', { noteId: n.id, ...where() }, API.service); sv.notes = sv.notes.filter(x => x.id !== n.id); toast('Note deleted'); ctx.repaint(); } catch (e) { toast(e.message, 'warn'); }
  }
}
