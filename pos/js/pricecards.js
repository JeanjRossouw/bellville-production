// Retail POS — price cards for the shop floor: a printed card per product with the company, the name, a short
// description, the price including VAT (the website's options listed with theirs, a design sold by size with each
// size's frame price), made-to-order and the SKU. On A4 paper: one, two or four cards a page. Products → Price cards,
// for the ticked products or those the filters show. Read only: nothing is written.
import { esc, toast, field, val, openModal, openPrint } from './ui.js';
import { barcodeSvg, encodable } from './barcode.js';
import { labelPrice } from './products.js';
import { frameSizesOf, fabricMetresOf } from './special-terms.js';

const SIZES = [
  { key: 'a6', label: 'A6 · four cards on an A4 page', per: 4, w: 105, h: 148.5 },
  { key: 'a5', label: 'A5 · two cards on an A4 page (landscape halves)', per: 2, w: 210, h: 148.5 },
  { key: 'a4', label: 'A4 · one card a page', per: 1, w: 210, h: 297 }
];
const pref = (k, d) => { try { const v = localStorage.getItem('pos.card.' + k); return v == null ? d : v; } catch (e) { return d; } };
const keep = (k, v) => { try { localStorage.setItem('pos.card.' + k, String(v)); } catch (e) { /* only a convenience */ } };
const short = (t, n) => { const s = String(t || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') + '…' : s; };
const priceOf = (p, v) => v && v.priceCents != null ? v.priceCents : p.priceCents;

// what one card says
export function cardOf(d, p, ent) {
  const vs = (d.variants || []).filter(v => v.productId === p.id && !v.archived);
  const sizes = frameSizesOf(p);
  const rows = sizes.length ? sizes.map(z => [z.size, labelPrice(z.framePriceCents) + (z.fabricMetres ? ' + ' + z.fabricMetres + ' m fabric' : ' + fabric')])
    : vs.length > 1 ? vs.slice(0, 10).map(v => [v.name, labelPrice(priceOf(p, v))]) : [];
  const prices = sizes.length ? sizes.map(z => z.framePriceCents) : vs.length ? vs.map(v => priceOf(p, v)) : [p.priceCents];
  const lo = Math.min(...prices), hi = Math.max(...prices);
  const head = sizes.length ? 'Frame from ' + labelPrice(lo) : lo === hi ? labelPrice(lo) : 'From ' + labelPrice(lo);
  const frame = !sizes.length && p.framePriceCents > 0 ? 'Or the frame in a fabric of your choice: ' + labelPrice(p.framePriceCents) + (fabricMetresOf(p, null) ? ' + ' + fabricMetresOf(p, null) + ' m fabric' : ' + fabric') : '';
  const code = (vs.length === 1 && ((vs[0].barcodes || [])[0] || vs[0].sku)) || (p.barcodes || [])[0] || p.sku || '';
  return { company: ent.tradingName || ent.legalName || '', logo: ent.logoUrl || '', name: p.name, kind: [p.brand, p.category].filter(Boolean).join(' · '), text: short(p.description, 260),
    head, rows, more: vs.length > 10 ? vs.length - 10 : 0, frame, made: p.type === 'mto' || sizes.length > 0, vat: !!ent.vatRegistered, code, sku: p.sku || '' };
}

const cardHtml = (c, o) => `<div class="pc"><div class="pc-top">${c.logo ? `<img class="pc-logo" src="${esc(c.logo)}" alt="">` : `<div class="pc-co">${esc(c.company)}</div>`}${c.kind ? `<div class="pc-kind">${esc(c.kind)}</div>` : ''}</div>
  <div class="pc-name">${esc(c.name)}</div>
  ${o.desc && c.text ? `<div class="pc-text">${esc(c.text)}</div>` : ''}
  <div class="pc-price">${esc(c.head)}</div>
  ${c.rows.length ? `<table class="pc-rows">${c.rows.map(r => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td></tr>`).join('')}${c.more ? `<tr><td colspan="2">and ${c.more} more</td></tr>` : ''}</table>` : ''}
  ${c.frame ? `<div class="pc-note">${esc(c.frame)}</div>` : ''}
  <div class="pc-foot"><div>${c.made ? '<div class="pc-made">Made to order</div>' : ''}${c.vat ? '<div class="pc-small">Prices include VAT</div>' : ''}${c.sku ? `<div class="pc-small">${esc(c.sku)}</div>` : ''}</div>
    ${o.bar && c.code && encodable(c.code) ? `<div class="pc-bar">${barcodeSvg(c.code, 34)}</div>` : ''}</div></div>`;

// the print page: cards laid out on A4, each its own size, cut lines between them
export function cardsPage(cards, size, o) {
  const s = SIZES.find(x => x.key === size) || SIZES[0];
  const big = s.key === 'a4' ? 1.7 : s.key === 'a5' ? 1.25 : 1;
  const pages = []; for (let i = 0; i < cards.length; i += s.per) pages.push(cards.slice(i, i + s.per));
  const body = pages.map(pg => `<div class="pc-page pc-${s.key}">${pg.map(c => cardHtml(c, o)).join('')}</div>`).join('');
  const css = `@page { size: A4 portrait; margin: 0; } html, body { margin: 0; }
    .pc-page { width: 210mm; height: 297mm; display: grid; ${s.key === 'a6' ? 'grid-template-columns: 105mm 105mm; grid-template-rows: 148.5mm 148.5mm;' : s.key === 'a5' ? 'grid-template-rows: 148.5mm 148.5mm;' : ''} break-after: page; page-break-after: always; box-sizing: border-box; }
    .pc-page:last-child { break-after: auto; page-break-after: auto; }
    .pc { box-sizing: border-box; width: ${s.w}mm; height: ${s.h}mm; padding: ${(8 * big).toFixed(1)}mm; font-family: Arial, Helvetica, sans-serif; color: #111; display: flex; flex-direction: column; overflow: hidden; outline: 0.2mm dashed #bbb; outline-offset: -0.1mm; }
    .pc-top { display: flex; justify-content: space-between; align-items: center; gap: 4mm; border-bottom: 0.4mm solid #111; padding-bottom: 2mm; margin-bottom: ${(4 * big).toFixed(1)}mm; }
    .pc-co { font-size: ${(9 * big).toFixed(1)}pt; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; } .pc-logo { max-height: ${(10 * big).toFixed(1)}mm; max-width: 50%; }
    .pc-kind { font-size: ${(7.5 * big).toFixed(1)}pt; color: #555; text-transform: uppercase; letter-spacing: .08em; text-align: right; }
    .pc-name { font-size: ${(17 * big).toFixed(1)}pt; font-weight: 700; line-height: 1.1; margin-bottom: ${(2.5 * big).toFixed(1)}mm; }
    .pc-text { font-size: ${(8.5 * big).toFixed(1)}pt; line-height: 1.35; color: #333; margin-bottom: ${(3 * big).toFixed(1)}mm; }
    .pc-price { font-size: ${(26 * big).toFixed(1)}pt; font-weight: 800; line-height: 1.05; margin: ${(1 * big).toFixed(1)}mm 0 ${(2.5 * big).toFixed(1)}mm; }
    .pc-rows { border-collapse: collapse; width: 100%; font-size: ${(9 * big).toFixed(1)}pt; } .pc-rows td { padding: ${(0.8 * big).toFixed(1)}mm 0; border-bottom: 0.2mm solid #ddd; } .pc-rows td:last-child { text-align: right; font-weight: 700; white-space: nowrap; padding-left: 3mm; }
    .pc-note { font-size: ${(8.5 * big).toFixed(1)}pt; margin-top: 2mm; }
    .pc-foot { margin-top: auto; display: flex; justify-content: space-between; align-items: flex-end; gap: 3mm; padding-top: 2mm; }
    .pc-made { font-size: ${(8.5 * big).toFixed(1)}pt; font-weight: 700; text-transform: uppercase; letter-spacing: .08em; } .pc-small { font-size: ${(7 * big).toFixed(1)}pt; color: #555; }
    .pc-bar svg { width: ${(38 * big).toFixed(1)}mm; height: ${(9 * big).toFixed(1)}mm; display: block; }
    @media screen { body { background: #ddd; } .pc-page { background: #fff; margin: 6mm auto; box-shadow: 0 0 0 1px #bbb; } }`;
  return { body, css };
}

// Products → Price cards: the ticked products, or (none ticked) those the filters show
export function printPriceCards(d, items, what, eid) {
  const ent = (d.entities || []).find(e => e.id === eid) || {};
  const list = items.filter(p => !p.archived);
  if (!list.length) return toast('No products: search for them or tick them first.', 'warn');
  if (list.length > 300) return toast(list.length + ' products: narrow the search or tick the ones you want (300 at most).', 'warn');
  openModal('Price cards', `<p>${what}: <strong>${list.length} card${list.length === 1 ? '' : 's'}</strong>.</p>
    ${field('Card size', 'pc-size', { type: 'select', value: pref('size', 'a6'), options: SIZES.map(x => ({ value: x.key, label: x.label })) })}
    <label class="chk"><input type="checkbox" id="pc-desc"${pref('desc', '1') === '1' ? ' checked' : ''}> The description</label>
    <label class="chk"><input type="checkbox" id="pc-bar"${pref('bar', '1') === '1' ? ' checked' : ''}> The barcode</label>
    <p class="muted">The price includes VAT. A design sold by size shows each size's frame price and fabric; one with website options lists them with their prices. In the print window: A4, margins None, scale 100. Cut along the dashed lines.</p>`, {
    okLabel: 'Print', onOk: (w) => {
      const size = val(w, 'pc-size'), o = { desc: w.querySelector('#pc-desc').checked, bar: w.querySelector('#pc-bar').checked };
      keep('size', size); keep('desc', o.desc ? 1 : 0); keep('bar', o.bar ? 1 : 0);
      const page = cardsPage(list.map(p => cardOf(d, p, ent)), size, o);
      openPrint('Price cards', page.body, page.css);
      return true;
    } });
}
