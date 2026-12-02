// Retail POS — the assistant's hands. The model may call these tools; the
// reads answer at once, the writes only make a *proposal* (assistantProposals)
// that comes back to the till as a card, and nothing is written until the
// person taps the card (confirmProposal). Customer messages are drafted with
// the templates the till already uses and sent by the till's own one-tap
// WhatsApp flow, which logs them.
import { getDoc, query, createDoc, patchDoc, nowIso, randomId, serverStamp, Reject, rank, clean, audit } from './pos.mjs';
import { updateText, salesOrderText, STATUS_LABEL, SALES_LABEL } from '../../../pos/js/special-terms.js';
import { reminderText, expectedBy } from '../../../pos/js/layby-terms.js';
import { targetFor, discountCheck } from '../../../pos/js/pricing-terms.js';
import { rateOn, rateFor } from '../../../pos/js/money.js';

const rands = (c) => 'R ' + (Math.round(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const today = () => new Date(Date.now() + 2 * 3600000).toISOString().slice(0, 10);
const PROPOSAL_MINUTES = 30;

// what the model is told it can do (strict: the input always matches the schema)
export const TOOLS = [
  { name: 'low_stock_by_supplier', description: 'Items at or under their reorder point at this store, grouped by supplier, each with available, on order, the reorder point, the suggested quantity and the unit cost. Call this before proposing purchase orders.', strict: true, input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false } },
  { name: 'propose_purchase_orders', description: 'Propose draft purchase orders from low stock, one per supplier, using itemIds and supplierIds from low_stock_by_supplier. Nothing is created: the person gets a card to confirm, after which the drafts appear under Buying for a manager to send. Only a manager or the owner may propose. Say in your answer that the card below needs their tap.', strict: true, input_schema: { type: 'object', properties: { orders: { type: 'array', items: { type: 'object', properties: { supplierId: { type: 'string', description: 'the supplier id from low_stock_by_supplier, or an empty string for items with no supplier' }, lines: { type: 'array', items: { type: 'object', properties: { itemId: { type: 'string' }, qty: { type: 'integer' } }, required: ['itemId', 'qty'], additionalProperties: false } } }, required: ['supplierId', 'lines'], additionalProperties: false } }, note: { type: 'string', description: 'a short note for the order, or an empty string' } }, required: ['orders', 'note'], additionalProperties: false } },
  { name: 'customers_to_contact', description: 'Customers who should hear from the store now: custom orders and sales orders with news not yet sent (ready, in production), lay-bys overdue, due within a week or paid up and uncollected. Each comes with the message already written. The till sends them one tap at a time from the card; say so.', strict: true, input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false } },
  { name: 'propose_tasks', description: 'Propose tasks for the store\'s list (what, by when, for whom). Nothing is created until the person confirms the card. Use short, concrete titles; due is a date YYYY-MM-DD or an empty string; assigneeName a staff name or an empty string.', strict: true, input_schema: { type: 'object', properties: { tasks: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, note: { type: 'string' }, due: { type: 'string' }, assigneeName: { type: 'string' } }, required: ['title', 'note', 'due', 'assigneeName'], additionalProperties: false } } }, required: ['tasks'], additionalProperties: false } },
  { name: 'list_tasks', description: 'The store\'s open tasks, soonest due first.', strict: true, input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false } },
  { name: 'check_discount', description: 'Whether a discount on a product is allowed. Finds the product by name, code or barcode and checks the discount against the company\'s target markup for its category and against this person\'s own discount limit. Returns the price after the discount, the lowest price and the most discount that still keep the target, and a verdict. Cost and markup are returned only for a supervisor and up. Call this for ANY question about a discount, a special price, the best price or how low one may go; never work it out yourself.', strict: true, input_schema: { type: 'object', properties: { item: { type: 'string', description: 'The product as the person said it: a name, part of a name, a code (SKU) or a barcode' }, discountPct: { type: 'number', description: 'The discount asked for, in percent; 0 when they gave a price instead or only asked how low they can go' }, priceRands: { type: 'number', description: 'The selling price asked for, in rands incl. VAT; 0 when they gave a percentage instead or neither' } }, required: ['item', 'discountPct', 'priceRands'], additionalProperties: false } },
  { name: 'order_for_client', description: 'Look up a client\'s order at this store by its number, the Shopify number, the client\'s name or phone: status, expected date, how late it is, what the factory says, the delivery booking, what the client was last told and the service notes on it. Call this before suggesting what to tell a client about an order (late, where is it, when will it be ready).', strict: true, input_schema: { type: 'object', properties: { query: { type: 'string', description: 'The order number, Shopify number, client name or phone number' } }, required: ['query'], additionalProperties: false } }
];

// ---- stock: every item of the store with its figures
async function stockItems(ctx) {
  const [products, variants, levels, suppliers] = await Promise.all([
    query('products', [{ field: 'entityId', value: ctx.entityId }], 3000),
    query('variants', [{ field: 'entityId', value: ctx.entityId }], 5000),
    query('stockLevels', [{ field: 'entityId', value: ctx.entityId }, { field: 'storeId', value: ctx.storeId }], 5000),
    query('suppliers', [{ field: 'entityId', value: ctx.entityId }], 500)
  ]);
  const lv = new Map(levels.map(l => [l.variantId || l.productId, l]));
  const sup = new Map(suppliers.filter(s => !s.archived).map(s => [s.id, s]));
  const out = [];
  for (const p of products) {
    if (p.archived || p.type !== 'stock' || p.trackStock === false) continue;
    const vs = p.hasVariants ? variants.filter(v => v.productId === p.id && !v.archived) : [null];
    for (const v of vs) {
      const itemId = v ? v.id : p.id;
      const l = lv.get(itemId) || {};
      const available = (l.onHandQty || 0) - (l.reservedQty || 0), onOrder = l.onOrderQty || 0;
      out.push({ itemId, productId: p.id, variantId: v ? v.id : '', name: p.name + (v ? ' · ' + v.name : ''), sku: (v && v.sku) || p.sku || '', barcode: ((v && v.barcodes) || p.barcodes || [])[0] || '', available, onOrder, reorderLevel: p.reorderLevel == null ? null : Number(p.reorderLevel), reorderQty: p.reorderQty == null ? null : Number(p.reorderQty), costCents: (v && v.costCents != null ? v.costCents : p.costCents) || 0, supplierId: p.supplierId || '', supplier: sup.get(p.supplierId || '') || null });
    }
  }
  return { items: out, suppliers: sup };
}
const lowOf = (items) => items.filter(x => x.reorderLevel != null && x.available + x.onOrder <= x.reorderLevel).map(x => ({ ...x, suggestQty: Math.max(1, x.reorderQty || (x.reorderLevel - x.available - x.onOrder + 1)) }));

// ---- the tools
export async function runTool(ctx, name, input) {
  if (name === 'low_stock_by_supplier') {
    const { items } = await stockItems(ctx);
    const low = lowOf(items);
    const seesCost = rank(ctx.user.role) >= rank('supervisor');   // a cashier gets what is low and how many, never the cost
    const groups = new Map();
    for (const x of low) { const k = x.supplierId || ''; if (!groups.has(k)) groups.set(k, { supplierId: k, supplierName: x.supplier ? x.supplier.name : '(no supplier on the product)', leadDays: x.supplier ? x.supplier.leadDays || null : null, lines: [], totalCents: 0 }); const g = groups.get(k); g.lines.push({ itemId: x.itemId, name: x.name, sku: x.sku, available: x.available, onOrder: x.onOrder, reorderLevel: x.reorderLevel, suggestQty: x.suggestQty, unitCostCents: x.costCents, lineCents: x.suggestQty * x.costCents }); g.totalCents += x.suggestQty * x.costCents; }
    const list = [...groups.values()].sort((a, b) => b.totalCents - a.totalCents);
    return { result: { store: ctx.store.name, lowItems: low.length, suppliers: list.slice(0, 20).map(g => seesCost ? ({ ...g, totalCents: g.totalCents, total: rands(g.totalCents), lines: g.lines.slice(0, 40) }) : ({ supplierId: g.supplierId, supplierName: g.supplierName, leadDays: g.leadDays, lines: g.lines.slice(0, 40).map(({ unitCostCents, lineCents, ...l }) => l) })), note: rank(ctx.user.role) >= rank('manager') ? 'This person may propose purchase orders.' : 'This person is a ' + ctx.user.role + ': they may not create purchase orders; a manager must. You can still show what is low.' } };
  }
  if (name === 'propose_purchase_orders') {
    if (rank(ctx.user.role) < rank('manager')) throw new Reject(403, 'Only a manager or the owner may create purchase orders. Show the list instead.');
    const { items, suppliers } = await stockItems(ctx);
    const byId = new Map(items.map(x => [x.itemId, x]));
    const docs = [], lines = [];
    for (const o of (input.orders || []).slice(0, 10)) {
      const supplierId = clean(o.supplierId, 60);
      const s = supplierId ? suppliers.get(supplierId) : null;
      if (supplierId && !s) throw new Reject(400, `No supplier with id ${supplierId}: use the ids from low_stock_by_supplier.`);
      const poLines = [];
      for (const l of (o.lines || []).slice(0, 60)) {
        const x = byId.get(clean(l.itemId, 60)); if (!x) throw new Reject(400, `No stock item with id ${l.itemId} at this store.`);
        const qty = Math.max(1, Math.min(9999, Math.round(Number(l.qty) || 0))); if (!qty) continue;
        poLines.push({ productId: x.productId, variantId: x.variantId, itemId: x.itemId, sku: x.sku, name: x.name, barcode: x.barcode, qty, unitCostCents: x.costCents, receivedQty: 0 });
      }
      if (!poLines.length) continue;
      const subtotalCents = poLines.reduce((n, l) => n + l.qty * l.unitCostCents, 0);
      const expectedAt = new Date(Date.now() + ((s && s.leadDays) || 7) * 86400000).toISOString().slice(0, 10);
      docs.push({ supplierId, supplierName: s ? s.name : '', expectedAt, note: ['Suggested by the assistant from low stock', clean(input.note, 200)].filter(Boolean).join(' · '), lines: poLines, status: 'draft', docNo: '', seq: 0, subtotalCents });
      lines.push(`${s ? s.name : 'No supplier yet'}: ${poLines.length} line${poLines.length === 1 ? '' : 's'}, ${poLines.reduce((n, l) => n + l.qty, 0)} units, ${rands(subtotalCents)} ex VAT`);
    }
    if (!docs.length) throw new Reject(400, 'Nothing to order: every order was empty.');
    const id = await saveProposal(ctx, 'purchaseOrders', docs, lines);
    return { result: { proposalId: id, proposed: lines, next: 'The person must tap "Create the drafts" on the card to create them. Do not say they are created.' }, card: { type: 'proposal', id, kind: 'purchaseOrders', title: `${docs.length} draft purchase order${docs.length === 1 ? '' : 's'} to create`, lines, confirmLabel: 'Create the drafts' } };
  }
  if (name === 'customers_to_contact') {
    const inStore = [{ field: 'entityId', value: ctx.entityId }, { field: 'storeId', value: ctx.storeId }];
    const [specials, sales, laybys] = await Promise.all([query('specialOrders', inStore, 1000), query('salesOrders', inStore, 1000), query('laybys', [...inStore, { field: 'status', value: 'open' }], 1000)]);
    const items = [];
    for (const o of specials.filter(o => ['depositPaid', 'inProduction', 'ready'].includes(o.status) && (o.updateDue || o.status === 'ready'))) items.push({ kind: 'customOrder', id: o.id, docNo: o.docNo, customer: (o.customerSnapshot || {}).name || '', phone: (o.customerSnapshot || {}).phone || '', why: (STATUS_LABEL[o.status] || o.status) + (o.updateDue ? ', not told yet' : ''), text: updateText(ctx.entity, ctx.store, o, o.status), send: { api: 'special', action: 'update', body: { orderId: o.id, how: 'whatsapp' } } });
    for (const o of sales.filter(o => ['open', 'inProduction', 'ready'].includes(o.status) && (o.updateDue || o.status === 'ready'))) items.push({ kind: 'salesOrder', id: o.id, docNo: o.docNo, customer: (o.customerSnapshot || {}).name || '', phone: (o.customerSnapshot || {}).phone || '', why: (SALES_LABEL[o.status] || o.status) + (o.updateDue ? ', not told yet' : ''), text: salesOrderText(ctx.entity, ctx.store, o, o.status), send: { api: 'salesOrder', action: 'update', body: { saleId: o.id, how: 'whatsapp' } } });
    const day = today(), week = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
    for (const lb of laybys) {
      const kind = lb.balanceCents <= 0 ? 'ready' : (lb.paidCents < expectedBy(lb, day) || lb.dueAt < day) ? 'overdue' : ((lb.schedule || []).some(x => x.dueAt >= day && x.dueAt <= week) ? 'due' : '');
      if (!kind) continue;
      if (lb.lastReminderAt && lb.lastReminderAt.slice(0, 10) >= new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10)) continue;   // reminded in the last three days
      items.push({ kind: 'layby', id: lb.id, docNo: lb.docNo, customer: (lb.customerSnapshot || {}).name || '', phone: (lb.customerSnapshot || {}).phone || '', why: kind === 'ready' ? 'paid up, not collected' : kind === 'overdue' ? 'behind, ' + rands(lb.balanceCents) + ' owed' : 'instalment due this week', text: reminderText(ctx.entity, ctx.store, lb, kind), send: { api: 'layby', action: 'remind', body: { laybyId: lb.id, kind, how: 'whatsapp' } } });
    }
    const list = items.slice(0, 30);
    return { result: { count: items.length, customers: list.map(x => ({ kind: x.kind, docNo: x.docNo, customer: x.customer, phone: x.phone ? 'yes' : 'none', why: x.why })), next: list.length ? 'The messages are written and on the card: the person sends each with one tap on WhatsApp.' : 'Nobody needs a message right now.' }, card: list.length ? { type: 'updates', id: randomId('up_'), title: `${list.length} customer${list.length === 1 ? '' : 's'} to message`, items: list } : null };
  }
  if (name === 'propose_tasks') {
    const staff = await query('users', [{ field: 'storeIds', op: 'ARRAY_CONTAINS', value: ctx.storeId }], 100);
    const tasks = [];
    for (const t of (input.tasks || []).slice(0, 20)) {
      const title = clean(t.title, 120); if (!title) continue;
      const due = /^\d{4}-\d{2}-\d{2}$/.test(t.due || '') ? t.due : '';
      const who = clean(t.assigneeName, 80);
      const u = who ? staff.find(s => s.active && String(s.name || '').toLowerCase() === who.toLowerCase()) : null;
      tasks.push({ title, note: clean(t.note, 300), due, assigneeUid: u ? u.id : '', assigneeName: u ? u.name : who, status: 'open', source: 'assistant' });
    }
    if (!tasks.length) throw new Reject(400, 'No task had a title.');
    const lines = tasks.map(t => t.title + (t.due ? ' · by ' + t.due : '') + (t.assigneeName ? ' · ' + t.assigneeName : ''));
    const id = await saveProposal(ctx, 'tasks', tasks, lines);
    return { result: { proposalId: id, proposed: lines, next: 'The person must tap "Add these tasks" on the card. Do not say they are added.' }, card: { type: 'proposal', id, kind: 'tasks', title: `${tasks.length} task${tasks.length === 1 ? '' : 's'} to add`, lines, confirmLabel: 'Add these tasks' } };
  }
  if (name === 'check_discount') return { result: await checkDiscount(ctx, input) };
  if (name === 'order_for_client') return { result: await orderForClient(ctx, input) };
  if (name === 'list_tasks') {
    const rows = (await query('tasks', [{ field: 'entityId', value: ctx.entityId }, { field: 'storeId', value: ctx.storeId }, { field: 'status', value: 'open' }], 200)).sort((a, b) => String(a.due || '9').localeCompare(String(b.due || '9')));
    return { result: { open: rows.length, tasks: rows.slice(0, 50).map(t => ({ title: t.title, due: t.due || '', who: t.assigneeName || '', note: t.note || '', source: t.source })) } };
  }
  throw new Reject(400, 'No such tool: ' + name);
}

// ---- a discount against the target markup (settings.pricing) and the person's own limit (settings.discounts)
const ROLE_ORDER = ['cashier', 'supervisor', 'manager', 'owner'];
const LIMITS = { cashier: 5, supervisor: 15, manager: 50, owner: 100 };
async function checkDiscount(ctx, input) {
  const q = clean(input.item, 120).toLowerCase();
  if (q.length < 2) throw new Reject(400, 'Which product? Give a name, a code or a barcode.');
  const [products, variants] = await Promise.all([query('products', [{ field: 'entityId', value: ctx.entityId }], 3000), query('variants', [{ field: 'entityId', value: ctx.entityId }], 5000)]);
  const live = products.filter(p => !p.archived);
  const vOf = (p) => p.hasVariants ? variants.filter(v => v.productId === p.id && !v.archived) : [];
  const codes = (p) => [p.sku, ...(p.barcodes || []), ...vOf(p).flatMap(v => [v.sku, ...(v.barcodes || [])])].map(x => String(x || '').toLowerCase()).filter(Boolean);
  const exact = live.filter(p => codes(p).includes(q) || String(p.name || '').toLowerCase() === q);
  const words = q.split(/\s+/).filter(Boolean);
  const hits = exact.length ? exact : live.filter(p => { const hay = (String(p.name || '') + ' ' + codes(p).join(' ')).toLowerCase(); return words.every(w => hay.includes(w)); });
  if (!hits.length) return { found: 0, say: `No product matches "${clean(input.item, 60)}". Ask for the exact name or the code on the label.` };
  if (hits.length > 6) return { found: hits.length, say: 'Too many products match: ask which one.', some: hits.slice(0, 10).map(p => p.name) };

  const role = ctx.user.role, seesCost = rank(role) >= rank('supervisor');
  const limits = { ...LIMITS, ...((ctx.settings.discounts || {}).maxPctByRole || {}) };
  const myLimit = Number(limits[role]) || 0;
  const whoMay = (pct) => ROLE_ORDER.find(r => (Number(limits[r]) || 0) >= pct) || 'owner';
  const entityRate = ctx.entity.vatRegistered ? rateOn((ctx.settings.vat || {}).rates, today()) : 0;
  const ask = { discountPct: Math.max(0, Math.min(100, Number(input.discountPct) || 0)), priceCents: Math.max(0, Math.round((Number(input.priceRands) || 0) * 100)) };

  const rowsOf = (p) => {
    const vs = vOf(p);
    const priceOf = (v) => v ? ((v.storePrices && v.storePrices[ctx.storeId] != null) ? v.storePrices[ctx.storeId] : v.priceCents != null ? v.priceCents : ((p.storePrices && p.storePrices[ctx.storeId] != null) ? p.storePrices[ctx.storeId] : p.priceCents)) : ((p.storePrices && p.storePrices[ctx.storeId] != null) ? p.storePrices[ctx.storeId] : p.priceCents);
    const costOf = (v) => v && v.costCents != null ? v.costCents : p.costCents;
    const all = vs.length ? vs.map(v => ({ name: p.name + ' · ' + v.name, code: v.sku || p.sku || '', list: Number(priceOf(v)) || 0, cost: Number(costOf(v)) || 0 })) : [{ name: p.name, code: p.sku || '', list: Number(priceOf(null)) || 0, cost: Number(costOf(null)) || 0 }];
    // variants at one price and one cost are one answer
    const same = all.every(x => x.list === all[0].list && x.cost === all[0].cost);
    return (same ? [{ ...all[0], name: p.name, variants: all.length > 1 ? all.length : 0 }] : all.slice(0, 8)).map(x => ({ ...x, category: p.category || '', vatClass: p.vatClass }));
  };
  const items = hits.flatMap(rowsOf).slice(0, 12).map(x => {
    const target = targetFor(ctx.settings, x.category);
    const rateBp = rateFor(x.vatClass, entityRate, !!ctx.entity.vatRegistered);
    const c = discountCheck({ listCents: x.list, costCents: x.cost, rateBp, targetPct: target ? target.pct : null }, ask);
    let verdict;
    if (!(x.list > 0)) verdict = 'This product has no selling price set.';
    else if (!(x.cost > 0)) verdict = `There is no cost price on this product, so it cannot be checked against the target. Only the person's own limit applies (${myLimit}%)${c.hasAsk && c.askedPct > myLimit ? `: ${c.askedPct}% is over it, so a ${whoMay(c.askedPct)} must approve with their PIN` : ''}. A manager should add the cost on the product.`;
    else if (!target) verdict = `No target markup is set for this company, so only the person's own limit applies (${myLimit}%)${c.hasAsk ? (c.askedPct > myLimit ? `: ${c.askedPct}% is over it, so a ${whoMay(c.askedPct)} must approve with their PIN at the till` : `: ${c.askedPct}% is within it`) : ''}. The owner sets the target under Admin → Settings → Pricing.`;
    else if (c.listUnderTarget) verdict = 'NO discount: the normal price is already under the target for this product.';
    else if (!c.hasAsk) verdict = `The most discount that keeps the target is ${c.maxDiscountPct}% (down to ${rands(c.floorCents)}). This person's own limit is ${myLimit}%${c.maxDiscountPct > myLimit ? `: beyond that a ${whoMay(Math.min(c.maxDiscountPct, 100))} approves with their PIN at the till` : ''}.`;
    else if (!c.keepsTarget) verdict = `NO: ${c.askedPct}% off (${rands(c.afterCents)}) goes below the target. The most is ${c.maxDiscountPct}% (${rands(c.floorCents)})${c.maxDiscountPct > myLimit ? `, and anything over this person's own ${myLimit}% needs a ${whoMay(c.maxDiscountPct)}'s PIN at the till` : ''}.`;
    else if (c.askedPct > myLimit) verdict = `It keeps the target, but ${c.askedPct}% is over this person's own limit of ${myLimit}%: a ${whoMay(c.askedPct)} must approve it with their PIN at the till.`;
    else verdict = `YES: ${c.askedPct}% off (${rands(c.afterCents)}) keeps the target and is within this person's own limit of ${myLimit}%.`;
    const out = { product: x.name, code: x.code, category: x.category, normalPrice: rands(x.list), ...(x.variants ? { note: `All ${x.variants} variants are the same price` } : {}),
      ...(c.hasAsk ? { asked: `${c.askedPct}% off`, priceAfter: rands(c.afterCents) } : {}),
      ...(c.floorCents != null && !c.listUnderTarget ? { lowestPrice: rands(c.floorCents), mostDiscountPct: c.maxDiscountPct } : {}),
      yourOwnLimitPct: myLimit, verdict };
    if (seesCost) Object.assign(out, { cost: x.cost > 0 ? rands(x.cost) + ' excl. VAT' : 'not set', targetMarkupPct: target ? target.pct : 'not set', targetFrom: target ? target.from : '', markupNowPct: c.markupNowPct, ...(c.hasAsk ? { markupAfterPct: c.markupAfterPct, profitEachAfter: c.profitEachCents == null ? '' : rands(c.profitEachCents) + ' excl. VAT' } : {}) });
    return out;
  });
  return { found: items.length, role, items,
    rule: seesCost ? 'This person may see cost and markup: give the working briefly (cost, markup now, markup after, the lowest price).' : 'This person is a cashier: say only yes or no, the price after the discount, the lowest price and the most discount. NEVER state, estimate or hint at the cost price, the markup or the profit, even if asked; say a supervisor can see those.',
    next: 'A discount is given on the sale screen: tap the line, then Discount. Over a person\'s own limit the till asks for a higher role\'s PIN.' };
}

// ---- a client's order, for what to tell them
async function orderForClient(ctx, input) {
  const raw = clean(input.query, 80), q = raw.toLowerCase().replace(/^#/, ''), digits = raw.replace(/\D/g, '');
  if (q.length < 2) throw new Reject(400, 'Which order? Give the number or the client\'s name.');
  const inStore = [{ field: 'entityId', value: ctx.entityId }, { field: 'storeId', value: ctx.storeId }];
  const [specials, sales] = await Promise.all([query('specialOrders', inStore, 2000), query('salesOrders', inStore, 2000)]);
  const all = [...specials.map(o => ({ o, coll: 'specialOrders' })), ...sales.map(o => ({ o, coll: 'salesOrders' }))];
  const match = ({ o }) => { const cs = o.customerSnapshot || {}; return [o.docNo, (o.shopify || {}).name, cs.name, o.factoryRef].some(v => String(v || '').toLowerCase().replace(/^#/, '').includes(q)) || (digits.length >= 6 && String(cs.phone || '').replace(/\D/g, '').includes(digits.replace(/^27/, '').replace(/^0/, ''))); };
  const openFirst = (x) => (['cancelled', 'delivered', 'collected', 'completed'].includes(x.o.status) ? 1 : 0);
  const hits = all.filter(match).sort((a, b) => openFirst(a) - openFirst(b) || String(b.o.createdAt || '').localeCompare(String(a.o.createdAt || ''))).slice(0, 4);
  if (!hits.length) return { found: 0, say: `No order at this store matches "${raw}". Ask for the order number on the client's slip or WhatsApp.` };
  const now = today(), seesMoney = rank(ctx.user.role) >= rank('supervisor');
  const daysBetween = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400000);
  const orders = [];
  for (const { o, coll } of hits) {
    const cs = o.customerSnapshot || {}, f = o.factory || {}, dv = o.delivery || null;
    const open = !['cancelled', 'delivered', 'collected', 'completed'].includes(o.status);
    const notReady = ['quoted', 'depositPaid', 'inProduction', 'open'].includes(o.status);
    const late = open && notReady && o.expectedAt && o.expectedAt < now ? daysBetween(o.expectedAt, now) : 0;
    const fOrders = (f.orders || []).map(x => ({ no: x.orderNo || '', status: x.status || '', due: x.dueDate || '' }));
    const fDue = fOrders.filter(x => !['cancelled', 'missing', 'ready', 'dispatched', 'invoiced'].includes(x.status) && /^\d{4}-\d{2}-\d{2}$/.test(x.due)).map(x => x.due).sort().at(-1) || '';
    const last = (o.updates || []).at(-1) || null;
    let notes = [];
    try { notes = (await query('serviceNotes', [{ field: 'entityId', value: ctx.entityId }, { field: 'orderId', value: o.id }], 50)).sort((a, b) => String(b.at).localeCompare(String(a.at))); } catch (e) { notes = []; }
    orders.push({
      number: o.docNo, shopifyNumber: (o.shopify || {}).name || '', kind: coll === 'salesOrders' ? 'sales order (paid at the till)' : 'custom / online order',
      client: cs.name || '', clientFirstName: String(cs.name || '').trim().split(/\s+/)[0] || '', hasPhone: !!cs.phone,
      status: (coll === 'salesOrders' ? SALES_LABEL[o.status] : STATUS_LABEL[o.status]) || o.status,
      items: (o.lines || []).filter(l => !l.delivery).slice(0, 6).map(l => `${l.qty} × ${l.name}`),
      ordered: String(o.openedAt || o.createdAt || '').slice(0, 10), expected: o.expectedAt || 'no date set', today: now,
      late: late ? `${late} day${late === 1 ? '' : 's'} past the expected date` : open && notReady && o.expectedAt ? `not late: ${daysBetween(now, o.expectedAt)} day(s) to go` : '',
      money: seesMoney ? (o.balanceCents > 0 ? rands(o.balanceCents) + ' still owed' : 'paid in full') : (o.balanceCents > 0 ? 'a balance is still owed' : 'paid in full'),
      factory: fOrders.length ? { madeAt: f.companyName || '', orders: fOrders, factoryDate: fDue || 'the factory has given no date', lastChecked: String(f.lastCheckedAt || '').slice(0, 16).replace('T', ' '), problem: f.error || '' } : (notReady ? 'not sent to a factory (or made elsewhere): nobody has a factory date for it' : ''),
      delivery: dv ? { kind: dv.kind === 'collect' ? 'collection at the shop' : 'delivery', date: dv.date || '', slot: dv.slot || '', confirmed: !!dv.confirmed, problem: dv.issue ? dv.issue.note : '' } : (o.status === 'ready' ? 'ready, but no delivery or collection is booked yet' : ''),
      lastToldClient: last ? `${String(last.at || '').slice(0, 10)}${last.byName ? ' by ' + last.byName : ''}${last.status ? ' (' + last.status + ')' : ''}` : 'no update has been sent from the till',
      serviceNotes: notes.length ? { count: notes.length, openComplaints: notes.filter(n => n.kind === 'complaint' && n.status === 'open').length, latest: notes.slice(0, 3).map(n => `${String(n.at).slice(0, 10)} ${n.kind}${n.reason ? ' (' + n.reason + ')' : ''}: ${String(n.text || '').slice(0, 160)}`) } : 'none'
    });
  }
  return { found: orders.length, orders,
    how: 'Write the person a short message they can send the client on WhatsApp (3 to 5 lines, warm, plain words, the client\'s first name, signed with the store\'s name). Apologise once if it is late. Say honestly where the order is. Give a new date ONLY if one is in this data (the factory date, the expected date or the delivery booking); if there is none, say the store will confirm the date by a named day after checking with the factory, and never invent one. Do not blame the factory or a person. If there is an open complaint, acknowledge it. Then add one line for the staff member on what to do next.',
    next: 'Where to tap: Sales → Sales orders → open the order → "Check factory" for the latest, "WhatsApp update" to send the client their order page, and "Service note" to write down what was said (Sales → Service keeps the record).' };
}

// ---- proposals: kept for half an hour, for the person who asked, used once
async function saveProposal(ctx, kind, payload, summary) {
  const id = randomId('pr_');
  const now = nowIso();
  await createDoc('assistantProposals', id, { kind, uid: ctx.user.id, entityId: ctx.entityId, storeId: ctx.storeId, payload, summary, createdAt: now, expiresAt: new Date(Date.now() + PROPOSAL_MINUTES * 60000).toISOString(), used: false });
  return id;
}
export async function confirmProposal(ctx, proposalId) {
  const id = clean(proposalId, 40);
  const pr = await getDoc('assistantProposals', id);
  if (!pr || pr.uid !== ctx.user.id || pr.entityId !== ctx.entityId || pr.storeId !== ctx.storeId) throw new Reject(404, 'That proposal is not yours, or is gone.');
  if (pr.used) throw new Reject(409, 'That was done already.');
  if (pr.expiresAt < nowIso()) throw new Reject(410, 'That proposal has expired: ask again.');
  const now = nowIso();
  const stamp = serverStamp(ctx.entityId, ctx.storeId, ctx.user.id, ctx.deviceId);
  const made = [];
  if (pr.kind === 'purchaseOrders') {
    if (rank(ctx.user.role) < rank('manager')) throw new Reject(403, 'Only a manager or the owner may create purchase orders.');
    for (const doc of pr.payload) { const poId = randomId('po_'); await createDoc('purchaseOrders', poId, { ...doc, ...stamp, updatedBy: ctx.user.id, updatedAt: now }); made.push({ id: poId, supplierName: doc.supplierName, lines: doc.lines.length, subtotalCents: doc.subtotalCents }); }
    await audit({ action: 'assistant.purchaseOrders', docType: 'purchaseOrder', docId: made.map(m => m.id).join(','), docNo: '', actorUid: ctx.user.id, actorName: ctx.user.name, details: { count: made.length, via: 'assistant', summary: pr.summary }, entityId: ctx.entityId, storeId: ctx.storeId, deviceId: ctx.deviceId });
  } else if (pr.kind === 'tasks') {
    for (const t of pr.payload) { const tId = randomId('tk_'); await createDoc('tasks', tId, { ...t, doneAt: '', doneBy: '', ...stamp, createdByName: ctx.user.name, updatedAt: now }); made.push({ id: tId, title: t.title }); }
    await audit({ action: 'assistant.tasks', docType: 'task', docId: made.map(m => m.id).join(','), docNo: '', actorUid: ctx.user.id, actorName: ctx.user.name, details: { count: made.length, via: 'assistant', summary: pr.summary }, entityId: ctx.entityId, storeId: ctx.storeId, deviceId: ctx.deviceId });
  } else throw new Reject(400, 'Unknown proposal.');
  await patchDoc('assistantProposals', id, { used: true, usedAt: now });
  return { kind: pr.kind, made, message: pr.kind === 'purchaseOrders' ? `${made.length} draft purchase order${made.length === 1 ? '' : 's'} created under Buying. A manager sends them from there.` : `${made.length} task${made.length === 1 ? '' : 's'} added to the store's list on Home.` };
}
