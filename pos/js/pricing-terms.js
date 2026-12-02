// Retail POS — the target markup a company wants to keep on what it sells, and what a discount does to it. Shared by
// the settings form (browser) and the assistant's discount check (server).
//
//   settings/<entityId>.pricing = { targetMarkupPct: 60, byCategory: { 'RCB Range': 80, … } }
//
// Markup is on cost: (selling price excl. VAT − cost) ÷ cost. A category's own figure wins over the company's; with
// neither there is no target, and only each role's own discount limit applies.
import { exVat } from './money.js';

const pct = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= 2000 ? Math.round(n * 10) / 10 : null; };
const low = (s) => String(s == null ? '' : s).trim().toLowerCase();

export function pricingSettings(s = {}) {
  const p = s.pricing || {};
  const byCategory = {};
  Object.entries(p.byCategory || {}).forEach(([k, v]) => { const n = pct(v); if (String(k).trim() && n != null) byCategory[String(k).trim()] = n; });
  return { targetMarkupPct: p.targetMarkupPct === '' || p.targetMarkupPct == null ? null : pct(p.targetMarkupPct), byCategory };
}
// the target for a product's category: { pct, from: 'category' | 'company' } or null when none is set
export function targetFor(settings, category) {
  const p = pricingSettings(settings);
  const hit = Object.keys(p.byCategory).find(k => low(k) === low(category) && low(category));
  if (hit) return { pct: p.byCategory[hit], from: 'category' };
  return p.targetMarkupPct == null ? null : { pct: p.targetMarkupPct, from: 'company' };
}
// markup on cost of a VAT-inclusive price, in percent (one decimal); null without a cost
export function markupPct(priceInclCents, costCents, rateBp = 0) {
  if (!(costCents > 0)) return null;
  return Math.round(((exVat(priceInclCents, rateBp) - costCents) / costCents) * 1000) / 10;
}
// the lowest VAT-inclusive price (whole cents) that still makes the target markup on the cost
export function floorPriceCents(costCents, targetPct, rateBp = 0) {
  if (!(costCents > 0) || targetPct == null) return null;
  let price = Math.ceil(costCents * (1 + targetPct / 100) * (1 + rateBp / 10000));
  for (let i = 0; i < 5 && exVat(price, rateBp) - costCents < costCents * targetPct / 100 - 1e-9; i++) price++;   // the VAT is rounded: step up until the target holds
  return price;
}
// a discount on a list price, against the target: what the price becomes, what markup is left, and how far one may go
//   ask: { discountPct } or { priceCents } (the price wanted); neither → only the limits
export function discountCheck({ listCents, costCents, rateBp = 0, targetPct = null }, ask = {}) {
  const hasAsk = Number(ask.discountPct) > 0 || Number(ask.priceCents) > 0;
  const afterCents = !hasAsk ? listCents : Number(ask.priceCents) > 0 ? Math.round(Number(ask.priceCents)) : listCents - Math.round(listCents * Number(ask.discountPct) / 100);
  const askedPct = listCents > 0 ? Math.round((1 - afterCents / listCents) * 1000) / 10 : 0;
  const floorCents = floorPriceCents(costCents, targetPct, rateBp);
  const maxDiscountPct = floorCents == null || !(listCents > 0) ? null : Math.max(0, Math.floor((listCents - floorCents) * 1000 / listCents + 1e-6) / 10);   // rounded down to a tenth, so the most discount never dips under the target
  return {
    listCents, afterCents, askedPct, hasAsk,
    markupNowPct: markupPct(listCents, costCents, rateBp), markupAfterPct: markupPct(afterCents, costCents, rateBp),
    profitEachCents: costCents > 0 ? exVat(afterCents, rateBp) - costCents : null,
    floorCents, maxDiscountPct,
    keepsTarget: floorCents == null ? null : afterCents >= floorCents,
    listUnderTarget: floorCents != null && listCents < floorCents
  };
}
