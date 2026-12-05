// Retail POS — designs sold by size (headboards: Single, Three Quarter, Double, Queen, King).
//
// Each size of a design has its frame price (the item without fabric, incl. VAT) and the metres of
// fabric it takes, kept on the product:
//   products/<id>.frameSizes [ { size, framePriceCents, fabricMetres } ]
// The till then offers the sizes (not the website's size-and-fabric options) and the fabric is chosen
// from the catalogue: frame + metres × the fabric's price per metre, worked out again by the server.
// openSizes: one design (Products → Edit, or from the till). openSizeGrid: many designs on one sheet.
import { patchOne, batch, setOne, newId } from './db.js';
import * as auth from './auth.js';
import { esc, toast, openModal, money } from './ui.js';
import { centsOf, randsOf } from './money.js';
import { FRAME_SIZES } from './special-terms.js';

const key = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const metresOf = (s) => { const m = Number(String(s == null ? '' : s).replace(',', '.')); return Number.isFinite(m) && m > 0 ? Math.round(m * 100) / 100 : 0; };
const stored = (p) => (p && Array.isArray(p.frameSizes) ? p.frameSizes : []).filter(z => z && key(z.size));
// the standard five first, then any size of its own the design has
const rowsOf = (p) => { const had = stored(p); return [...FRAME_SIZES.map(n => had.find(z => key(z.size) === key(n)) || { size: n, framePriceCents: 0, fabricMetres: 0 }), ...had.filter(z => !FRAME_SIZES.some(n => key(n) === key(z.size)))]; };
const whole = (p) => ({ ...(Number.isInteger(p.priceCents) ? {} : { priceCents: Math.round(Number(p.priceCents) || 0) }), ...(Number.isInteger(p.costCents) ? {} : { costCents: Math.round(Number(p.costCents) || 0) }) });   // the rules want whole cents
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clean = (rows) => rows.map(z => ({ size: String(z.size).trim().slice(0, 40), framePriceCents: Math.max(0, Math.round(Number(z.framePriceCents) || 0)), fabricMetres: metresOf(z.fabricMetres) })).filter(z => z.size && (z.framePriceCents > 0 || z.fabricMetres > 0));

export const sizesTableHtml = (p) => `<table class="tbl fs-tbl"><thead><tr><th>Size</th><th>Frame price (R, incl. VAT)</th><th>Fabric (metres)</th></tr></thead><tbody>
  ${rowsOf(p).map(z => `<tr data-fs><td><input data-fs-size value="${esc(z.size)}"></td><td><input data-fs-frame inputmode="decimal" value="${z.framePriceCents > 0 ? randsOf(z.framePriceCents) : ''}" placeholder="blank = not sold"></td><td><input data-fs-m inputmode="decimal" value="${z.fabricMetres > 0 ? esc(z.fabricMetres) : ''}"></td></tr>`).join('')}</tbody></table>`;
export const readSizes = (root) => clean([...root.querySelectorAll('[data-fs]')].map(tr => ({ size: tr.querySelector('[data-fs-size]').value, framePriceCents: centsOf(tr.querySelector('[data-fs-frame]').value), fabricMetres: tr.querySelector('[data-fs-m]').value })));

// one design's sizes
export function openSizes(p, then) {
  if (!auth.atLeast('manager')) return toast('Ask a manager to set the sizes of ' + p.name + '.', 'warn');
  openModal('Sizes: ' + p.name, `<p class="muted">For each size: the frame price (without fabric) and the metres of fabric it takes. The till then asks the size and the fabric: frame + metres × the fabric’s price per metre. Leave a size’s frame price blank if it is not sold.</p>${sizesTableHtml(p)}`, {
    okLabel: 'Save', onOk: async (w) => {
      const sizes = readSizes(w);
      if (new Set(sizes.map(z => key(z.size))).size !== sizes.length) { toast('Each size once.', 'warn'); return false; }
      try { await patchOne('products', p.id, { frameSizes: sizes, ...whole(p), ...auth.touch() }); } catch (e) { toast(e.message, 'warn'); return false; }
      p.frameSizes = sizes; toast('Sizes saved on ' + p.name); if (then) setTimeout(then, 0); return true;
    } });
}

// many designs on one sheet: a row per design, the five sizes across, with a line that fills the empty boxes
export function openSizeGrid(items, what, entityId) {
  if (!auth.atLeast('manager')) return toast('A manager sets the sizes.', 'warn');
  if (!items.length) return toast('No products: search for the designs first (e.g. “headboard”), or tick them.', 'warn');
  const MAX = 150, list = items.slice().sort((a, b) => String(a.name).localeCompare(String(b.name))).slice(0, MAX);
  const cell = (p, n) => { const z = stored(p).find(x => key(x.size) === key(n)) || {}; return `<td><input data-g-frame="${esc(n)}" inputmode="decimal" value="${z.framePriceCents > 0 ? randsOf(z.framePriceCents) : ''}"></td><td><input class="fs-m" data-g-m="${esc(n)}" inputmode="decimal" value="${z.fabricMetres > 0 ? esc(z.fabricMetres) : ''}"></td>`; };
  const m = openModal('Sizes and frame prices', `<p>${what}${items.length > MAX ? ` — the first ${MAX} are here: narrow the search for the rest.` : ''}. For each design and size: the <strong>frame price</strong> (R, incl. VAT, without fabric) and the <strong>metres</strong> of fabric it takes. The till then offers these sizes and you choose the fabric.</p>
    <div class="tbl-wrap"><table class="tbl fs-grid"><thead><tr><th>Design</th>${FRAME_SIZES.map(n => `<th colspan="2">${esc(n)}</th>`).join('')}</tr>
      <tr class="fs-sub"><th></th>${FRAME_SIZES.map(() => '<th>Frame R</th><th>m</th>').join('')}</tr>
      <tr class="fs-fill"><th>Fill the empty boxes with <button type="button" class="btn ghost sm" data-fill="1">Fill</button></th>${FRAME_SIZES.map(n => `<td><input data-f-frame="${esc(n)}" inputmode="decimal" placeholder="frame"></td><td><input class="fs-m" data-f-m="${esc(n)}" inputmode="decimal" placeholder="m"></td>`).join('')}</tr></thead>
      <tbody>${list.map(p => `<tr data-g="${esc(p.id)}"><td>${esc(p.name)}${p.archived ? ' <span class="chip off">archived</span>' : ''}</td>${FRAME_SIZES.map(n => cell(p, n)).join('')}</tr>`).join('')}</tbody></table></div>`, {
    okLabel: 'Save', onOk: async (w) => {
      const ops = []; let bad = '';
      for (const tr of w.querySelectorAll('[data-g]')) {
        const p = list.find(x => x.id === tr.dataset.g), had = stored(p);
        const five = FRAME_SIZES.map(n => ({ size: n, framePriceCents: centsOf(tr.querySelector(`[data-g-frame="${n}"]`).value), fabricMetres: tr.querySelector(`[data-g-m="${n}"]`).value }));
        if (five.some(z => z.framePriceCents < 0)) bad = p.name;
        const next = clean([...five, ...had.filter(z => !FRAME_SIZES.some(n => key(n) === key(z.size)))]);
        if (!same(next, clean(had))) ops.push({ p, next });
      }
      if (bad) { toast('A frame price on ' + bad + ' is wrong.', 'warn'); return false; }
      if (!ops.length) { toast('Nothing changed.'); return true; }
      try {
        await batch(ops.map(o => ({ op: 'update', coll: 'products', id: o.p.id, data: { frameSizes: o.next, ...whole(o.p), ...auth.touch() } })));
        await setOne('auditLog', newId('auditLog'), { action: 'product.sizes', docType: 'product', docId: '', docNo: '', actorUid: auth.session.uid, actorName: auth.session.user.name, overrideUid: '', overrideName: '', details: { products: ops.length }, ...auth.stamp(entityId, '') }).catch(() => {});
        ops.forEach(o => { o.p.frameSizes = o.next; });
        toast(`Sizes saved on ${ops.length} design${ops.length === 1 ? '' : 's'}`); return true;
      } catch (e) { toast(e.message, 'warn'); return false; }
    } });
  m.wrap.querySelector('.modal-card').classList.add('wide', 'xwide');
  m.wrap.addEventListener('click', (e) => {
    if (!e.target.closest('[data-fill]')) return;
    let n = 0;
    for (const s of FRAME_SIZES) {
      const fr = m.wrap.querySelector(`[data-f-frame="${s}"]`).value.trim(), mt = m.wrap.querySelector(`[data-f-m="${s}"]`).value.trim();
      if (fr) m.wrap.querySelectorAll(`[data-g-frame="${s}"]`).forEach(i => { if (!i.value.trim()) { i.value = fr; n++; } });
      if (mt) m.wrap.querySelectorAll(`[data-g-m="${s}"]`).forEach(i => { if (!i.value.trim()) { i.value = mt; n++; } });
    }
    toast(n ? n + ' empty box' + (n === 1 ? '' : 'es') + ' filled: check them, then Save.' : 'Type a frame price or the metres in the top line first.');
  });
}
export const sizesSummary = (p) => stored(p).filter(z => z.framePriceCents > 0).map(z => z.size + ' ' + money(z.framePriceCents) + (z.fabricMetres ? ' · ' + z.fabricMetres + ' m' : '')).join(', ');
