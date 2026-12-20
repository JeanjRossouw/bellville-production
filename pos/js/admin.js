// Retail POS — Admin: companies (entities), stores, registers and each
// company's settings. The owner sets up companies and stores; a manager
// looks after registers and settings within their reach. Every save
// appends an audit row saying what changed.
import { setOne, patchOne, newId, nowIso } from './db.js';
import * as auth from './auth.js';
import { esc, toast, field, row, val, checks, empty, openModal } from './ui.js';
import { pricingSettings } from './pricing-terms.js';
import { ORDER_TERMS } from './special-terms.js';

export const PAYMENT_METHODS = [
  { key: 'cash', label: 'Cash' }, { key: 'card', label: 'Card' }, { key: 'eft', label: 'EFT' }, { key: 'qr', label: 'QR (SnapScan, Zapper)' },
  { key: 'voucher', label: 'Gift voucher' }, { key: 'storeCredit', label: 'Store credit' }, { key: 'account', label: 'On account' }
];
export const SERIES = [
  { key: 'invoicePrefix', label: 'Invoice', suffix: '' }, { key: 'creditNotePrefix', label: 'Credit note', suffix: '-CN' },
  { key: 'laybyPrefix', label: 'Lay-by', suffix: '-LB' }, { key: 'specialOrderPrefix', label: 'Special order', suffix: '-SO' },
  { key: 'poPrefix', label: 'Purchase order', suffix: '-PO' }, { key: 'grvPrefix', label: 'Goods received', suffix: '-GRV' }, { key: 'transferPrefix', label: 'Transfer', suffix: '-TR' }
];
export const defaultSettings = () => ({
  vat: { rates: [{ rateBp: 1500, effectiveFrom: '2018-04-01' }] },
  receipt: { header: '', footer: 'Thank you for your support.', returnPolicy: '' },
  discounts: { maxPctByRole: { cashier: 5, supervisor: 15, manager: 50, owner: 100 } },
  cash: { varianceLimitCents: 5000 },
  layby: { minDepositPct: 20, termDays: 90, penaltyPct: 1, frequency: 'monthly', reminderDays: 3 },
  specialOrder: { leadDays: 42, terms: ORDER_TERMS },
  stock: { allowNegative: false },
  buying: { updateCostsOnReceive: true },
  xero: { autoDaily: false, accounts: {} },
  loyalty: { enabled: false, pointsPerRand: 1, pointValueCents: 5, minRedeemPoints: 100, expiryMonths: 12, tiers: [{ name: 'Bronze', fromCents: 0, multiplier: 1 }, { name: 'Silver', fromCents: 1000000, multiplier: 1.25 }, { name: 'Gold', fromCents: 5000000, multiplier: 1.5 }] },
  session: { idleLogoutMinutes: 10, pinLength: 6 },
  numbering: { blockSize: 50, refillBelow: 10 },
  reports: { phone: '', email: '' },
  returns: { windowDays: 7, reasons: ['Changed mind', 'Faulty', 'Wrong item', 'Damaged', 'Other'] }
});

// rands typed on a screen → whole cents; never a float kept
export const centsOf = (s) => { const n = Number(String(s || '').replace(/[^\d.-]/g, '')); return Number.isFinite(n) ? Math.round(n * 100) : 0; };
export const randsOf = (c) => (Math.round(Number(c) || 0) / 100).toFixed(2);
const CODE = /^[A-Z0-9][A-Z0-9-]{0,15}$/;
const codeOf = (s) => String(s || '').trim().toUpperCase().replace(/\s+/g, '-');
// (the postal code's id is '-postal': '-code' is the company's or store's own code box)
const addrFields = (p, a = {}) => row(field('Street', p + '-line1', { value: a.line1 }), field('Suburb / area', p + '-line2', { value: a.line2 })) + row(field('City', p + '-city', { value: a.city }), field('Postal code', p + '-postal', { value: a.code }));
const addrOf = (w, p) => ({ line1: val(w, p + '-line1'), line2: val(w, p + '-line2'), city: val(w, p + '-city'), code: val(w, p + '-postal') });
const addrText = (a) => [a && a.line1, a && a.line2, a && a.city, a && a.code].filter(Boolean).join(', ');
const bool = (w, id) => { const e = w.querySelector('#' + id); return !!(e && e.checked); };
const check = (label, id, on) => `<label class="chk"><input type="checkbox" id="${id}"${on ? ' checked' : ''}> ${esc(label)}</label>`;

async function logChange(entityId, storeId, action, docType, docId, details) {
  try { await setOne('auditLog', newId('auditLog'), { action, docType, docId, docNo: '', actorUid: auth.session.uid, actorName: auth.session.user.name, overrideUid: '', overrideName: '', details, ...auth.stamp(entityId, storeId) }); }
  catch (e) { console.error('audit failed', e); }
}
// which top-level fields differ (for the audit row)
const changed = (before, after) => Object.keys(after).filter(k => JSON.stringify(before[k]) !== JSON.stringify(after[k]) && !['updatedAt', 'updatedBy'].includes(k));

// ------------------------------------------------------------ companies --
export function companiesHtml(d) {
  const isOwner = auth.session.user.role === 'owner';
  const editing = d.editId ? d.entities.find(e => e.id === d.editId) : null;
  const e = editing || {};
  const form = !isOwner ? '' : `<div class="card" id="en-form"><h2>${editing ? 'Edit ' + esc(e.tradingName || e.legalName) : 'Add a company'}</h2>
    ${row(field('Code (short, used in document numbers; cannot change later)', 'en-code', { value: e.id, placeholder: 'e.g. BF', disabled: !!editing }), field('Trading name', 'en-trading', { value: e.tradingName, placeholder: 'e.g. Bellville Furniture' }))}
    ${row(field('Legal name', 'en-legal', { value: e.legalName, placeholder: 'e.g. Bellville Furniture (Pty) Ltd' }), field('Registration no', 'en-reg', { value: e.regNo }))}
    <div class="fld-row"><div class="fld"><span>VAT</span>${check('VAT registered', 'en-vatreg', e.vatRegistered)}</div>${field('VAT number', 'en-vatno', { value: e.vatNo, placeholder: '4…' })}</div>
    <div class="fld"><span>Document prefixes</span><div class="prefix-grid">${SERIES.map(s => `<label>${esc(s.label)}<input id="en-${s.key}" value="${esc(e[s.key] || '')}" placeholder="${esc((e.id || 'XX') + s.suffix)}"></label>`).join('')}</div></div>
    ${addrFields('en', e.address)}
    ${row(field('Phone', 'en-phone', { value: e.phone }), field('Email', 'en-email', { value: e.email, type: 'email' }))}
    ${row(field('Website', 'en-web', { value: e.website }), `<div class="fld"><span>Logo (on invoices, quotes, slips, price tags and the client's order page)</span><input type="hidden" id="en-logo" value="${esc(e.logoUrl || '')}"><div class="logo-pick"><img id="en-logo-img" alt=""${e.logoUrl ? ` src="${esc(e.logoUrl)}"` : ' hidden'}><label class="btn ghost sm">Upload logo<input type="file" id="en-logo-file" accept="image/png,image/jpeg,image/webp" hidden></label><button type="button" class="btn ghost sm" data-act="logo-clear"${e.logoUrl ? '' : ' hidden'}>Remove</button></div></div>`)}
    <div class="fld"><span>Bank details (on invoices)</span>${row(field('Bank', 'en-bank', { value: e.bank && e.bank.name }), field('Account name', 'en-bankname', { value: e.bank && e.bank.accountName }))}${row(field('Account number', 'en-bankno', { value: e.bank && e.bank.accountNo }), field('Branch code', 'en-branch', { value: e.bank && e.bank.branchCode }))}</div>
    ${editing ? check('Active', 'en-active', e.active !== false) : ''}
    <div class="card-actions"><button class="btn primary" data-act="entity-save">${editing ? 'Save' : 'Add company'}</button>${editing ? '<button class="btn ghost" data-act="entity-cancel">Cancel</button>' : ''}</div>
  </div>`;
  const testCard = isOwner && !d.isTest && d.entities.length ? `<div class="card test-card"><h2>Test login</h2><p class="muted">A separate practice business with its own login, to try anything (sales, orders, returns, settings) without touching the live shop. It can be filled with a demo business. Nothing in it reaches the factory, the website or a customer.</p><div class="btn-row"><button class="btn" data-act="test-space">Test login…</button></div></div>` : '';
  return `<div class="page-head"><h1>Companies</h1><p class="sub">Each legal entity: its own VAT status, numbering and invoices</p></div>
    ${form}${testCard}
    ${d.entities.length ? `<div class="grid cards">${d.entities.map(x => `<div class="card${x.active === false ? ' off' : ''}">
      <h2>${esc(x.tradingName || x.legalName)} <span class="chip">${esc(x.id)}</span>${x.active === false ? ' <span class="chip">inactive</span>' : ''}</h2>
      <p>${esc(x.legalName)}${x.regNo ? ' · ' + esc(x.regNo) : ''}<br><span class="muted">${x.vatRegistered ? 'VAT registered · ' + esc(x.vatNo) : 'Not VAT registered'}</span></p>
      <p class="muted">${esc(addrText(x.address))}${x.phone ? '<br>' + esc(x.phone) : ''}${x.email ? ' · ' + esc(x.email) : ''}</p>
      <p class="muted">Invoices ${esc(x.invoicePrefix)}-000001 · credit notes ${esc(x.creditNotePrefix)}-000001</p>
      ${isOwner ? `<div class="card-actions"><button class="btn ghost sm" data-act="entity-edit" data-id="${esc(x.id)}">Edit</button></div>` : ''}
    </div>`).join('')}</div>` : empty('No companies yet', isOwner ? 'Add the first one above.' : 'The owner adds companies.') + (isOwner && d.demoOk ? `<div class="card demo-card"><h2>Or look around a demo business</h2>
      <p class="muted">Demo Furniture Co: two stores with tills, staff with PINs, couches made to order in fabrics, stock, customers with accounts, and six months of trading replayed day by day through the real system (sales, orders, quotes, lay-bys, returns, cash-ups). Only in an empty space like this one; it takes a few minutes.</p>
      <div class="btn-row"><button class="btn primary" data-act="demo-build">Build the demo business (6 months of trading)</button></div></div>` : '')}`;
}
export async function entitySave(w, d) {
  const editing = d.editId ? d.entities.find(e => e.id === d.editId) : null;
  const id = editing ? editing.id : codeOf(val(w, 'en-code'));
  if (!CODE.test(id)) return toast('The code is letters and digits, e.g. BF or PF.', 'warn');
  if (!editing && d.entities.some(e => e.id === id)) return toast('That code is taken.', 'warn');
  const vatRegistered = bool(w, 'en-vatreg');
  const data = {
    legalName: val(w, 'en-legal'), tradingName: val(w, 'en-trading') || val(w, 'en-legal'), regNo: val(w, 'en-reg'),
    vatRegistered, vatNo: vatRegistered ? val(w, 'en-vatno') : '',
    address: addrOf(w, 'en'), phone: val(w, 'en-phone'), email: val(w, 'en-email'), website: val(w, 'en-web'), logoUrl: val(w, 'en-logo'),
    bank: { name: val(w, 'en-bank'), accountName: val(w, 'en-bankname'), accountNo: val(w, 'en-bankno'), branchCode: val(w, 'en-branch') },
    active: editing ? bool(w, 'en-active') : true
  };
  SERIES.forEach(s => { data[s.key] = codeOf(val(w, 'en-' + s.key)) || id + s.suffix; });
  if (!data.legalName) return toast('Fill in the legal name.', 'warn');
  if (vatRegistered && !/^\d{10}$/.test(data.vatNo)) return toast('A South African VAT number is 10 digits.', 'warn');
  try {
    if (editing) {
      await patchOne('entities', id, { ...data, ...auth.touch() });
      await logChange(id, '', 'entity.save', 'entity', id, { changed: changed(editing, data) });
      toast(data.tradingName + ' saved');
    } else {
      await setOne('entities', id, { ...data, ...auth.stamp(id, '') });
      await setOne('settings', id, { ...defaultSettings(), ...auth.stamp(id, '') });
      await logChange(id, '', 'entity.create', 'entity', id, { tradingName: data.tradingName, vatRegistered });
      toast(data.tradingName + ' added. Now add its stores, then check its Settings.');
    }
    return true;
  } catch (e) { toast('Could not save: ' + e.message, 'warn'); return false; }
}

// --------------------------------------------------------------- stores --
export function storesHtml(d) {
  const isOwner = auth.session.user.role === 'owner';
  const editing = d.editId ? d.stores.find(s => s.id === d.editId) : null;
  const s = editing || {};
  const entName = (id) => { const e = d.entities.find(x => x.id === id); return e ? (e.tradingName || e.legalName) : id; };
  const form = !isOwner ? '' : !d.entities.length ? '<div class="card muted">Add a company first.</div>' : `<div class="card"><h2>${editing ? 'Edit ' + esc(s.name) : 'Add a store'}</h2>
    ${row(field('Code (cannot change later)', 'st-code', { value: s.id, placeholder: 'e.g. BF-BELL', disabled: !!editing }), field('Company', 'st-entity', { type: 'select', value: s.entityId || d.entities[0].id, options: d.entities.map(e => ({ value: e.id, label: e.tradingName || e.legalName })), disabled: !!editing }))}
    ${row(field('Store name', 'st-name', { value: s.name, placeholder: 'e.g. Bellville' }), field('Phone', 'st-phone', { value: s.phone }))}
    ${addrFields('st', s.address)}
    ${field('Email', 'st-email', { value: s.email, type: 'email' })}
    <div class="fld"><span>Payment methods at this store</span><div class="checks inline">${PAYMENT_METHODS.map(m => `<label><input type="checkbox" data-pm="${m.key}"${(s.paymentMethods || ['cash', 'card']).includes(m.key) ? ' checked' : ''}> ${esc(m.label)}</label>`).join('')}</div></div>
    ${row(field('Receipt header (blank = the company’s)', 'st-rhead', { type: 'textarea', value: s.receiptHeader }), field('Receipt footer (blank = the company’s)', 'st-rfoot', { type: 'textarea', value: s.receiptFooter }))}
    ${field('Till printer: print agent address (optional)', 'st-agent', { value: s.printAgentUrl, placeholder: 'e.g. http://192.168.0.20:9100/print — a small program on the shop network that passes the slip to the printer' })}
    ${editing ? check('Active', 'st-active', s.active !== false) : ''}
    <div class="card-actions"><button class="btn primary" data-act="store-save">${editing ? 'Save' : 'Add store'}</button>${editing ? '<button class="btn ghost" data-act="store-cancel">Cancel</button>' : ''}</div>
  </div>`;
  return `<div class="page-head"><h1>Stores</h1><p class="sub">Each store belongs to one company; registers and tills belong to a store</p></div>
    ${form}
    ${d.stores.length ? `<div class="card" style="padding:0;overflow:auto"><table class="tbl"><thead><tr><th>Store</th><th>Company</th><th>Payment methods</th><th>Address</th><th></th></tr></thead>
      <tbody>${d.stores.map(x => `<tr class="${x.active === false ? 'off' : ''}"><td><strong>${esc(x.name)}</strong> <span class="chip">${esc(x.id)}</span>${x.active === false ? ' <span class="chip">inactive</span>' : ''}</td><td>${esc(entName(x.entityId))}</td><td class="muted">${esc((x.paymentMethods || []).map(k => (PAYMENT_METHODS.find(m => m.key === k) || { label: k }).label).join(', '))}</td><td class="muted">${esc(addrText(x.address))}</td><td class="r">${isOwner ? `<button class="btn ghost sm" data-act="store-edit" data-id="${esc(x.id)}">Edit</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`
      : empty('No stores yet', isOwner ? 'Add one above.' : 'The owner adds stores.')}`;
}
export async function storeSave(w, d) {
  const editing = d.editId ? d.stores.find(s => s.id === d.editId) : null;
  const id = editing ? editing.id : codeOf(val(w, 'st-code'));
  if (!CODE.test(id)) return toast('The code is letters and digits, e.g. BF-BELL.', 'warn');
  if (!editing && d.stores.some(s => s.id === id)) return toast('That code is taken.', 'warn');
  const entityId = editing ? editing.entityId : val(w, 'st-entity');
  const data = {
    name: val(w, 'st-name'), phone: val(w, 'st-phone'), email: val(w, 'st-email'), address: addrOf(w, 'st'),
    paymentMethods: checks(w, 'data-pm'), receiptHeader: val(w, 'st-rhead'), receiptFooter: val(w, 'st-rfoot'), printAgentUrl: val(w, 'st-agent'),
    active: editing ? bool(w, 'st-active') : true
  };
  if (!data.name) return toast('Give the store a name.', 'warn');
  if (!data.paymentMethods.length) return toast('Tick at least one payment method.', 'warn');
  try {
    if (editing) { await patchOne('stores', id, { ...data, ...auth.touch() }); await logChange(entityId, id, 'store.save', 'store', id, { changed: changed(editing, data) }); toast(data.name + ' saved'); }
    else { await setOne('stores', id, { ...data, ...auth.stamp(entityId, id) }); await logChange(entityId, id, 'store.create', 'store', id, { name: data.name }); toast(data.name + ' added'); }
    return true;
  } catch (e) { toast('Could not save: ' + e.message, 'warn'); return false; }
}

// ------------------------------------------------------------ registers --
export function registersHtml(d) {
  const mine = d.stores.filter(s => auth.inStore(s.id) && auth.inEntity(s.entityId));
  const editing = d.editId ? d.registers.find(r => r.id === d.editId) : null;
  const r = editing || {};
  const storeName = (id) => (d.stores.find(s => s.id === id) || { name: id }).name;
  const form = !mine.length ? '<div class="card muted">No stores yet.</div>' : `<div class="card"><h2>${editing ? 'Edit ' + esc(r.name) : 'Add a register'}</h2>
    ${row(field('Store', 'rg-store', { type: 'select', value: r.storeId || mine[0].id, options: mine.map(s => ({ value: s.id, label: s.name })), disabled: !!editing }), field('Name', 'rg-name', { value: r.name, placeholder: 'e.g. Till 1' }))}
    ${editing ? check('Active', 'rg-active', r.active !== false) : ''}
    <div class="card-actions"><button class="btn primary" data-act="register-save">${editing ? 'Save' : 'Add register'}</button>${editing ? '<button class="btn ghost" data-act="register-cancel">Cancel</button>' : ''}</div>
  </div>`;
  return `<div class="page-head"><h1>Registers</h1><p class="sub">A register is a till point with its own cash drawer and shifts</p></div>
    ${form}
    ${d.registers.length ? `<div class="card" style="padding:0;overflow:auto"><table class="tbl"><thead><tr><th>Register</th><th>Store</th><th>Shift</th><th></th></tr></thead>
      <tbody>${d.registers.map(x => `<tr class="${x.active === false ? 'off' : ''}"><td><strong>${esc(x.name)}</strong>${x.active === false ? ' <span class="chip">inactive</span>' : ''}</td><td>${esc(storeName(x.storeId))}</td><td class="muted">${x.currentShiftId ? 'open' : 'closed'}</td><td class="r"><button class="btn ghost sm" data-act="register-edit" data-id="${esc(x.id)}">Edit</button></td></tr>`).join('')}</tbody></table></div>`
      : empty('No registers yet')}`;
}
export async function registerSave(w, d) {
  const editing = d.editId ? d.registers.find(r => r.id === d.editId) : null;
  const storeId = editing ? editing.storeId : val(w, 'rg-store');
  const store = d.stores.find(s => s.id === storeId);
  if (!store) return toast('Choose a store.', 'warn');
  const data = { name: val(w, 'rg-name'), active: editing ? bool(w, 'rg-active') : true };
  if (!data.name) return toast('Give the register a name.', 'warn');
  try {
    if (editing) { await patchOne('registers', editing.id, { ...data, ...auth.touch() }); await logChange(store.entityId, storeId, 'register.save', 'register', editing.id, { changed: changed(editing, data) }); toast(data.name + ' saved'); }
    else { const id = newId('registers'); await setOne('registers', id, { ...data, currentShiftId: '', ...auth.stamp(store.entityId, storeId) }); await logChange(store.entityId, storeId, 'register.create', 'register', id, { name: data.name }); toast(data.name + ' added'); }
    return true;
  } catch (e) { toast('Could not save: ' + e.message, 'warn'); return false; }
}

// ------------------------------------------------------------- settings --
export function settingsHtml(d) {
  const mine = d.entities.filter(e => auth.inEntity(e.id));
  if (!mine.length) return `<div class="page-head"><h1>Settings</h1></div>${empty('No companies yet')}`;
  const eid = mine.some(e => e.id === d.settingsEntity) ? d.settingsEntity : mine[0].id;
  const s = { ...defaultSettings(), ...(d.settings[eid] || {}) };
  const ent = mine.find(e => e.id === eid);
  const owner = auth.session.user.role === 'owner';
  const pct = (role) => (s.discounts && s.discounts.maxPctByRole && s.discounts.maxPctByRole[role]) ?? defaultSettings().discounts.maxPctByRole[role];
  // the target markup, and this company's product categories (those in use, and any that still carry a target)
  const pr = pricingSettings(s);
  const cats = [...new Set([...(d.catalogue || []).filter(p => p.entityId === eid && !p.archived).map(p => String(p.category || '').trim()), ...Object.keys(pr.byCategory)].filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return `<div class="page-head"><h1>Settings</h1>
      <div class="fld" style="margin:0;min-width:220px"><select id="se-entity">${mine.map(e => `<option value="${esc(e.id)}"${e.id === eid ? ' selected' : ''}>${esc(e.tradingName || e.legalName)}</option>`).join('')}</select></div></div>
    <div id="se-form" data-entity="${esc(eid)}">
    <div class="grid two">
      <div class="card"><h2>VAT</h2>
        <p class="muted">${ent.vatRegistered ? 'VAT registered (' + esc(ent.vatNo) + '). Prices include VAT; the rate in force on the day of the sale applies.' : 'Not VAT registered: no VAT on documents. The rates below are kept for when that changes.'}</p>
        <table class="tbl" id="se-rates"><thead><tr><th>Rate %</th><th>From</th><th></th></tr></thead><tbody>
          ${(s.vat.rates || []).map((r, i) => `<tr><td><input class="in-sm" data-rate="${i}" value="${(r.rateBp / 100).toFixed(2).replace(/\.?0+$/, '')}" inputmode="decimal"></td><td><input class="in-sm" type="date" data-from="${i}" value="${esc(r.effectiveFrom)}"></td><td class="r"><button class="icon-btn" data-act="rate-del" data-i="${i}" title="Remove">✕</button></td></tr>`).join('')}
        </tbody></table>
        <div class="card-actions"><button class="btn ghost sm" data-act="rate-add">＋ Rate change</button></div>
      </div>
      <div class="card"><h2>Receipts</h2>
        ${field('Header (under the company name)', 'se-rhead', { type: 'textarea', value: s.receipt.header, placeholder: 'e.g. Shop 4, Bellville Mall · 021 000 0000' })}
        ${field('Footer', 'se-rfoot', { type: 'textarea', value: s.receipt.footer })}
      </div>
      <div class="card"><h2>Discounts: the most each role may give</h2>
        <div class="grid four">${['cashier', 'supervisor', 'manager', 'owner'].map(r => field(r[0].toUpperCase() + r.slice(1) + ' %', 'se-disc-' + r, { value: pct(r), type: 'number', min: 0, max: 100 })).join('')}</div>
        <p class="muted">More than that needs the PIN of a role that may.</p>
        <label class="chk"><input type="checkbox" id="se-sup-nopin"${(s.approvals || {}).supervisorNoPin ? ' checked' : ''}> Supervisors may approve anything that needs a manager, and are not asked for a PIN</label>
        <p class="muted">With this ticked a supervisor can give any discount, change a price, refund, adjust stock, confirm a bank payment and so on by themselves, and a supervisor's PIN approves it for a cashier. Every such step is still on the audit log under their name. What only the owner may do is unchanged.</p>
      </div>
      <div class="card" id="se-pricing"><h2>Pricing: the target markup</h2>
        <p class="muted">The markup on cost the company wants to keep: (selling price excl. VAT − cost) ÷ cost. The assistant (the ? button) checks a discount against it and says the lowest price allowed. Cashiers are told yes or no and the lowest price, never the cost.</p>
        ${field('Target markup % for the company (empty: no target)', 'se-pr-target', { value: pr.targetMarkupPct == null ? '' : pr.targetMarkupPct, type: 'number', min: 0, max: 2000, step: '0.1', placeholder: 'e.g. 60' })}
        ${cats.length ? `<div class="fld"><span>A category's own target % (empty: the company's)</span><div class="pr-cats">${cats.map(c => `<label class="pr-cat"><span>${esc(c)}</span><input class="in-sm" type="number" min="0" max="2000" step="0.1" data-prcat="${esc(c)}" value="${pr.byCategory[c] == null ? '' : pr.byCategory[c]}" placeholder="${pr.targetMarkupPct == null ? '' : pr.targetMarkupPct}"></label>`).join('')}</div></div>` : '<p class="muted">Give products a category (Products) to set a different target for some of them.</p>'}
      </div>
      <div class="card"><h2>Cash</h2>
        ${field('Variance limit at close (R)', 'se-variance', { value: randsOf(s.cash.varianceLimitCents), inputmode: 'decimal' })}
        <p class="muted">A difference between expected and counted cash beyond this needs a manager’s note.</p>
      </div>
      <div class="card"><h2>Lay-bys</h2>
        <div class="grid three">${field('Minimum deposit %', 'se-lb-dep', { value: s.layby.minDepositPct, type: 'number', min: 0, max: 100 })}${field('Longest term (days)', 'se-lb-term', { value: s.layby.termDays, type: 'number', min: 7 })}${field('Cancellation penalty % (at most 1)', 'se-lb-pen', { value: s.layby.penaltyPct, type: 'number', min: 0, max: 1, step: '0.1' })}</div>
        <div class="grid two">${field('Instalments', 'se-lb-freq', { type: 'select', value: s.layby.frequency || 'monthly', options: [{ value: 'weekly', label: 'Weekly' }, { value: 'fortnightly', label: 'Every two weeks' }, { value: 'monthly', label: 'Monthly' }] })}${field('Remind days before an instalment', 'se-lb-rem', { value: s.layby.reminderDays == null ? 3 : s.layby.reminderDays, type: 'number', min: 0 })}</div>
        <p class="muted">Section 62 of the Consumer Protection Act: the penalty is at most 1% of the full price, is disclosed on the agreement before the customer signs, and is never charged on death or hospitalisation.</p>
      </div>
      <div class="card"><h2>EFT and QR payments</h2>
        ${field('When an EFT or QR payment is recorded', 'se-pay-bank', { type: 'select', value: (s.payments || {}).bankReceived ? 'received' : 'confirm', options: [{ value: 'confirm', label: 'It waits: a manager confirms it against the bank statement, and it counts from then' }, { value: 'received', label: 'It counts as paid at once: we record it only when the money is in the bank' }] })}
        <p class="muted">Applies to sales, sales orders and account payments from now on. Payments already awaiting the bank still need confirming.</p>
      </div>
      <div class="card"><h2>Stock</h2>
        ${field('Selling below zero', 'se-stock-neg', { type: 'select', value: (s.stock || {}).allowNegative ? 'allow' : 'block', options: [{ value: 'block', label: 'Blocked: a manager’s PIN lets a sale through, and it is audited' }, { value: 'allow', label: 'Allowed, with a warning on the till (the count is then wrong)' }] })}
        <p class="muted">A sale rung up offline is always written (the goods have left) and flagged for the stock count. Made-to-order items are never counted.</p>
      </div>
      <div class="card"><h2>Special orders (made to order)</h2>
        ${field('Usual lead time (days): sets the “Expected by” date on a new sales order', 'se-so-lead', { value: (s.specialOrder || {}).leadDays == null ? 42 : s.specialOrder.leadDays, type: 'number', min: 1 })}
        ${field('Wording printed on the sales order', 'se-so-terms', { type: 'textarea', rows: 3, value: (s.specialOrder || {}).terms == null ? ORDER_TERMS : s.specialOrder.terms })}
        <p class="muted">No signature and no minimum deposit on a sales order: you type what the client paid, and the client signs your own form.</p>
      </div>
      <div class="card"><h2>Deliveries</h2>
        ${(() => { const dl = s.delivery || {}; const days = Array.isArray(dl.days) && dl.days.length ? dl.days : [1, 2, 3, 4, 5, 6]; return `
        <div class="grid two">${field('Delivery fee (R, incl. VAT), the default on the till', 'se-dl-fee', { value: dl.defaultFeeCents ? randsOf(dl.defaultFeeCents) : '', inputmode: 'decimal' })}${field('Deliveries per time slot', 'se-dl-per', { value: dl.perSlot || 4, type: 'number', min: 1 })}</div>
        <div class="fld"><label>Delivery days</label><div class="btn-row">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((n, i) => `<label class="chk"><input type="checkbox" data-dlday="${i + 1}"${days.includes(i + 1) ? ' checked' : ''}> ${n}</label>`).join('')}</div></div>
        <div class="grid two">${field('Time slots (comma between)', 'se-dl-slots', { value: (Array.isArray(dl.slots) && dl.slots.length ? dl.slots : ['08:00–12:00', '12:00–17:00']).join(', ') })}${field('Earliest: days from today', 'se-dl-lead', { value: dl.leadDays == null ? 1 : dl.leadDays, type: 'number', min: 0 })}</div>
        <p class="muted">Once an order is ready and paid, the client picks a day and a slot on their order page; you confirm it on To do. Dispatch gives it to a driver and writes the tax invoice.</p>`; })()}
        <h3>Drivers</h3>
        <div id="se-drivers" data-entity="${esc(eid)}"><p class="muted">Loading…</p></div>
      </div>
      ${owner ? `<div class="card"><h2>Factory</h2>
        <p class="muted">The Factory Manager company that builds this company's custom orders. Once a deposit is paid the order goes into that factory's orders by itself, with the <em>store</em> as the customer: the factory sees what to make, for which store and by when, never the retail customer. The factory's status comes back to the till.</p>
        <div id="se-factory" data-entity="${esc(eid)}"><p class="muted">Loading…</p></div>
      </div>` : ''}
      ${owner ? `<div class="card"><h2>Client messages</h2>
        <p class="muted">An order's updates sent by themselves: when its status moves at the till or at the factory, when the factory moves the expected date, when it is booked, dispatched or cancelled. The same text as the WhatsApp button, by SMS, email or WhatsApp, logged on the order. Where nobody can be reached the order stays on To do for a person.</p>
        <div id="se-notify" data-entity="${esc(eid)}"><p class="muted">Loading…</p></div>
      </div>` : ''}
      ${owner ? `<div class="card"><h2>Shopify</h2>
        <p class="muted">The online shop. The POS is master for stock and pushes what is available per store to the shop's location after every movement; the shop is master for content; orders come in by webhook and take stock; discount codes and consented customers are shared. The app's keys are kept on the server and never shown again.</p>
        <div id="se-shop" data-entity="${esc(eid)}"><p class="muted">Loading…</p></div>
      </div>` : ''}
      <div class="card"><h2>Loyalty points</h2>
        <label class="chk"><input type="checkbox" id="se-loy-on"${(s.loyalty || {}).enabled ? ' checked' : ''}> Customers on a sale earn points, and pay with them</label>
        <div class="grid four">${field('Points per rand spent', 'se-loy-rate', { value: (s.loyalty || {}).pointsPerRand == null ? 1 : s.loyalty.pointsPerRand, type: 'number', min: 0, step: '0.1' })}${field('A point is worth (cents)', 'se-loy-value', { value: (s.loyalty || {}).pointValueCents == null ? 5 : s.loyalty.pointValueCents, type: 'number', min: 1 })}${field('Fewest points to redeem', 'se-loy-min', { value: (s.loyalty || {}).minRedeemPoints == null ? 100 : s.loyalty.minRedeemPoints, type: 'number', min: 0 })}${field('Points expire after (months, 0 = never)', 'se-loy-exp', { value: (s.loyalty || {}).expiryMonths == null ? 12 : s.loyalty.expiryMonths, type: 'number', min: 0 })}</div>
        <p class="muted">Tiers by lifetime spend: the multiplier scales what is earned.</p>
        <div class="grid three">${[0, 1, 2].map(i => { const t = ((s.loyalty || {}).tiers || [])[i] || {}; return `<div class="card" style="padding:.5rem .7rem">${field('Tier ' + (i + 1), 'se-tier-name-' + i, { value: t.name == null ? ['Bronze', 'Silver', 'Gold'][i] : t.name })}${field('From spend (R)', 'se-tier-from-' + i, { value: t.fromCents == null ? [0, 10000, 50000][i] : t.fromCents / 100, type: 'number', min: 0 })}${field('Multiplier', 'se-tier-mult-' + i, { value: t.multiplier == null ? [1, 1.25, 1.5][i] : t.multiplier, type: 'number', min: 0, step: '0.05' })}</div>`; }).join('')}</div>
      </div>
      <div class="card"><h2>Xero: the daily sales journal</h2>
        <label class="chk"><input type="checkbox" id="se-xero-auto"${(s.xero || {}).autoDaily ? ' checked' : ''}> Build yesterday’s journal every morning and post it when Xero is connected</label>
        <p class="muted">One balanced manual journal per company per day. The account codes are Xero’s: sales (ex VAT), VAT output, the bank or clearing account for each tender, and the liabilities for deposits, store credit, vouchers and points. Connect Xero under Reports → Xero.</p>
        <div class="grid four">${[['sales', 'Sales (ex VAT)', '200'], ['vat', 'VAT output', '820'], ['cash', 'Cash takings', '090'], ['card', 'Card takings', '091'], ['eft', 'EFT', '090'], ['qr', 'QR payments', '091'], ['account', 'Customer accounts', '610'], ['storeCredit', 'Store credit owed', '860'], ['voucher', 'Vouchers outstanding', '861'], ['layby', 'Lay-by deposits', '862'], ['specialOrder', 'Custom order deposits', '863'], ['points', 'Loyalty points owed', '864'], ['exchange', 'Exchange clearing', '865'], ['rounding', 'Cash rounding', '260'], ['penalty', 'Cancellation penalties', '270']].map(([k, l, dflt]) => field(l, 'se-xa-' + k, { value: ((s.xero || {}).accounts || {})[k] || dflt })).join('')}</div>
      </div>
      <div class="card"><h2>Buying</h2>
        <label class="chk"><input type="checkbox" id="se-buy-cost"${(s.buying || {}).updateCostsOnReceive === false ? '' : ' checked'}> When stock is received, set the product’s cost to the new weighted average (landed)</label>
      </div>
      <div class="card"><h2>Returns</h2>
        <div class="grid two">${field('Return window (days)', 'se-ret-days', { value: (s.returns || {}).windowDays, type: 'number', min: 0 })}${field('Reason codes (comma separated)', 'se-ret-reasons', { value: ((s.returns || {}).reasons || []).join(', ') })}</div>
        <p class="muted">After the window a manager’s PIN is needed. A return without a receipt is store credit only, with a manager’s PIN. A made-to-order item always needs a manager.</p>
      </div>
      <div class="card"><h2>Daily summary to the owner</h2>
        <div class="grid two">${field('WhatsApp number', 'se-rep-phone', { value: (s.reports || {}).phone, inputmode: 'tel', placeholder: '082 123 4567' })}${field('Email', 'se-rep-email', { value: (s.reports || {}).email, type: 'email' })}</div>
        <p class="muted">When a register closes, the Z-report summary is offered to send here.</p>
      </div>
      <div class="card"><h2>Tills</h2>
        <div class="grid three">${field('Lock after quiet minutes', 'se-idle', { value: s.session.idleLogoutMinutes, type: 'number', min: 1 })}${field('PIN length', 'se-pinlen', { type: 'select', value: String(s.session.pinLength), options: [4, 5, 6].map(n => ({ value: String(n), label: n + ' digits' })) })}${field('Numbers per block (offline)', 'se-block', { value: s.numbering.blockSize, type: 'number', min: 10, max: 500 })}</div>
      </div>
    </div>
    <div class="card-actions"><button class="btn primary" data-act="settings-save">Save settings</button></div>
    </div>`;
}
export function settingsRead(w) {
  const rows = [...w.querySelectorAll('#se-rates tbody tr')];
  const rates = rows.map(tr => ({ rateBp: Math.round(Number(tr.querySelector('[data-rate]').value) * 100), effectiveFrom: tr.querySelector('[data-from]').value }))
    .filter(r => Number.isFinite(r.rateBp) && r.rateBp >= 0 && /^\d{4}-\d{2}-\d{2}$/.test(r.effectiveFrom))
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  const num = (id, min, max, dflt) => { const n = Number(val(w, id)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt; };
  return {
    vat: { rates },
    receipt: { header: val(w, 'se-rhead'), footer: val(w, 'se-rfoot'), returnPolicy: '' },
    pricing: { targetMarkupPct: val(w, 'se-pr-target') === '' ? null : num('se-pr-target', 0, 2000, null), byCategory: Object.fromEntries([...w.querySelectorAll('[data-prcat]')].filter(x => x.value.trim() !== '' && Number.isFinite(Number(x.value)) && Number(x.value) >= 0).map(x => [x.dataset.prcat, Math.min(2000, Math.round(Number(x.value) * 10) / 10)])) },
    discounts: { maxPctByRole: { cashier: num('se-disc-cashier', 0, 100, 5), supervisor: num('se-disc-supervisor', 0, 100, 15), manager: num('se-disc-manager', 0, 100, 50), owner: num('se-disc-owner', 0, 100, 100) } },
    cash: { varianceLimitCents: centsOf(val(w, 'se-variance')) },
    layby: { minDepositPct: num('se-lb-dep', 0, 100, 20), termDays: num('se-lb-term', 7, 3650, 90), penaltyPct: num('se-lb-pen', 0, 1, 1), frequency: val(w, 'se-lb-freq') || 'monthly', reminderDays: num('se-lb-rem', 0, 60, 3) },
    specialOrder: { leadDays: num('se-so-lead', 1, 365, 42), terms: val(w, 'se-so-terms').slice(0, 2000) },
    delivery: { defaultFeeCents: centsOf(val(w, 'se-dl-fee')), perSlot: num('se-dl-per', 1, 100, 4), leadDays: num('se-dl-lead', 0, 30, 1), days: [...w.querySelectorAll('[data-dlday]')].filter(x => x.checked).map(x => Number(x.dataset.dlday)), slots: val(w, 'se-dl-slots').split(',').map(x => x.trim()).filter(Boolean).slice(0, 8) },
    stock: { allowNegative: val(w, 'se-stock-neg') === 'allow' },
    payments: { bankReceived: val(w, 'se-pay-bank') === 'received' },
    buying: { updateCostsOnReceive: !!w.querySelector('#se-buy-cost').checked },
    approvals: { supervisorNoPin: !!(w.querySelector('#se-sup-nopin') || {}).checked },
    xero: { autoDaily: !!w.querySelector('#se-xero-auto').checked, accounts: Object.fromEntries(['sales', 'vat', 'cash', 'card', 'eft', 'qr', 'account', 'storeCredit', 'voucher', 'layby', 'specialOrder', 'points', 'exchange', 'rounding', 'penalty'].map(k => [k, val(w, 'se-xa-' + k)])) },
    loyalty: { enabled: !!w.querySelector('#se-loy-on').checked, pointsPerRand: Number(val(w, 'se-loy-rate')) || 0, pointValueCents: num('se-loy-value', 1, 100000, 5), minRedeemPoints: num('se-loy-min', 0, 1000000, 100), expiryMonths: num('se-loy-exp', 0, 120, 12), tiers: [0, 1, 2].map(i => ({ name: val(w, 'se-tier-name-' + i) || 'Tier ' + (i + 1), fromCents: Math.round((Number(val(w, 'se-tier-from-' + i)) || 0) * 100), multiplier: Number(val(w, 'se-tier-mult-' + i)) || 1 })) },
    session: { idleLogoutMinutes: num('se-idle', 1, 1440, 10), pinLength: num('se-pinlen', 4, 6, 6) },
    numbering: { blockSize: num('se-block', 10, 500, 50), refillBelow: 10 },
    reports: { phone: val(w, 'se-rep-phone'), email: val(w, 'se-rep-email') },
    returns: { windowDays: num('se-ret-days', 0, 3650, 7), reasons: val(w, 'se-ret-reasons').split(',').map(x => x.trim()).filter(Boolean) }
  };
}
export async function settingsSave(w, d) {
  const eid = w.querySelector('#se-form').dataset.entity;
  const data = settingsRead(w);
  if (!data.vat.rates.length) return toast('Keep at least one VAT rate with a date.', 'warn');
  const before = d.settings[eid] || null;
  data.xero = { ...((before || {}).xero || {}), ...data.xero };   // the connection fields stay
  try {
    if (before) await patchOne('settings', eid, { ...data, ...auth.touch() });
    else await setOne('settings', eid, { ...data, ...auth.stamp(eid, '') });
    await logChange(eid, '', 'settings.save', 'settings', eid, { changed: changed(before || {}, data) });
    auth.setIdleMinutes(data.session.idleLogoutMinutes);
    toast('Settings saved');
    return true;
  } catch (e) { toast('Could not save: ' + e.message, 'warn'); return false; }
}
// add/remove a VAT rate row without losing what is typed elsewhere
export function rateAdd(w) {
  const tb = w.querySelector('#se-rates tbody'); const i = tb.children.length;
  tb.insertAdjacentHTML('beforeend', `<tr><td><input class="in-sm" data-rate="${i}" value="15" inputmode="decimal"></td><td><input class="in-sm" type="date" data-from="${i}" value="${nowIso().slice(0, 10)}"></td><td class="r"><button class="icon-btn" data-act="rate-del" data-i="${i}" title="Remove">✕</button></td></tr>`);
}
export function rateDel(w, i) { const tr = w.querySelectorAll('#se-rates tbody tr')[Number(i)]; if (tr) tr.remove(); }

// the owner's test business and its login (pos-auth testSpace): an email that is not their own, e.g. name+test@gmail.com
export async function testSpace() {
  let had = null;
  try { had = (await auth.api('testSpace', { peek: true })).testSpace; } catch (e) { return toast(e.message, 'warn'); }
  const mine = (auth.session.user && auth.session.user.email) || '';
  const guess = had ? had.email : mine.includes('@') ? mine.replace('@', '+test@') : '';
  openModal('Test login', `<p>${had ? `The test login is <strong>${esc(had.email)}</strong>. Send it the set-your-password email again below if need be.` : 'A practice business of its own with a login that signs in as its owner. Use an email other than your own login: with Gmail, <strong>yourname+test@gmail.com</strong> arrives in your own inbox.'}</p>
    ${field('Email for the test login', 'ts-email', { value: guess, type: 'email' })}
    <p class="muted">Sign in with it on this page (sign out first, or use another browser). In the test business, Admin → Companies offers <strong>Build the demo business</strong>: months of made-up trading to try everything on. It never expires and says TEST at the top of every screen.</p>`, {
    okLabel: had ? 'Send the email again' : 'Make the test login', onOk: async (w) => {
      const email = val(w, 'ts-email');
      try { const r = await auth.api('testSpace', { email, continueUrl: location.origin + '/pos/' }); toast(r.text); return true; } catch (e) { toast(e.message, 'warn'); return false; }
    } });
}

// the company's logo from a picture file: its white border trimmed, made no bigger than 600 px, the white made see-through
// (so it sits on any paper), kept on the company as a picture (a data link) so it needs no website of its own
export async function logoFromFile(file) {
  const url = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(file); });
  const img = new Image(); img.src = url; await img.decode();
  const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; const x = c.getContext('2d'); x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, c.width, c.height).data; let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
  for (let y = 0; y < c.height; y++) for (let i = 0; i < c.width; i++) { const k = (y * c.width + i) * 4; if (d[k + 3] > 20 && (d[k] + d[k + 1] + d[k + 2]) / 3 < 220) { if (i < x0) x0 = i; if (i > x1) x1 = i; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
  if (x1 < 0) { x0 = 0; y0 = 0; x1 = c.width - 1; y1 = c.height - 1; }
  const pad = Math.round(Math.max(x1 - x0, y1 - y0) * 0.02); x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(c.width - 1, x1 + pad); y1 = Math.min(c.height - 1, y1 + pad);
  const w = x1 - x0 + 1, h = y1 - y0 + 1, s = Math.min(1, 600 / Math.max(w, h));
  const o = document.createElement('canvas'); o.width = Math.max(1, Math.round(w * s)); o.height = Math.max(1, Math.round(h * s));
  const ox = o.getContext('2d'); ox.imageSmoothingQuality = 'high'; ox.drawImage(c, x0, y0, w, h, 0, 0, o.width, o.height);
  const od = ox.getImageData(0, 0, o.width, o.height);
  for (let k = 0; k < od.data.length; k += 4) { const v = (od.data[k] + od.data[k + 1] + od.data[k + 2]) / 3; if (v > 240) od.data[k + 3] = 0; }
  ox.putImageData(od, 0, 0);
  const png = o.toDataURL('image/png');
  if (png.length > 700000) throw new Error('That picture is too detailed for a logo: use a simpler PNG or JPG.');
  return png;
}
export async function onLogoFile(w, input) {
  const f = input.files && input.files[0]; if (!f) return;
  try { const url = await logoFromFile(f); w.querySelector('#en-logo').value = url; const im = w.querySelector('#en-logo-img'); im.src = url; im.hidden = false; const rm = w.querySelector('[data-act=logo-clear]'); if (rm) rm.hidden = false; toast('Logo ready: tap Save to keep it.'); }
  catch (e) { toast(e.message || 'That file is not a picture.', 'warn'); }
  input.value = '';
}
export function clearLogo(w) { w.querySelector('#en-logo').value = ''; const im = w.querySelector('#en-logo-img'); im.removeAttribute('src'); im.hidden = true; const rm = w.querySelector('[data-act=logo-clear]'); if (rm) rm.hidden = true; }
