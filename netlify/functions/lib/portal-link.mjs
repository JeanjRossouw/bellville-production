// Retail POS → a portal in the Production Manager (the other app, with its own database).
//
// A POS company whose own factory works from the Production Manager's portal links to a "portal" instead of a
// Factory Manager company. The till needs nothing new for it: the portal is a relay company in the factory app's
// records (companies/pm-<business>), so Send to factory, the status read back, the cancellation and the handover
// all work as they do for any factory. The portal feed (lib/portal-feed.mjs) carries the relay's orders into the
// Production Manager, as orders with that business's own supplier (e.g. "ReptiCube Factory"): they show on the
// staff portal under that supplier and on the supplier's own login-locked portal. What the factory does there
// (started, done, a new date) comes back onto the relay's orders, where the till reads it.
import { getDoc, createDoc } from './factory-firestore.mjs';

// the portals a company may link to: the relay company's id → the Production Manager business and its supplier
export const PORTALS = {
  'pm-repticube': { biz: 'repticube', supplier: 'ReptiCube Factory', supplierId: 'MFG-POS-repticube', name: 'Production Manager: ReptiCube portal', orderPrefix: 'RC-' }
};
export const isPortal = (cid) => Object.prototype.hasOwnProperty.call(PORTALS, String(cid || ''));
export const portalChoices = () => Object.entries(PORTALS).map(([id, p]) => ({ id, name: p.name, status: 'portal' }));

// the relay company, made the first time an owner links to the portal. Nobody is a member of it: no login opens it.
export async function ensurePortalCompany(cid) {
  const p = PORTALS[cid]; if (!p) return '';
  const now = new Date().toISOString();
  if (!(await getDoc('companies/' + cid))) await createDoc('companies/' + cid, { name: p.name, relay: 'production', biz: p.biz, supplier: p.supplier, ownerUid: '', plan: 'free', status: 'free', createdAt: now, createdBy: 'POS' });
  if (!(await getDoc(`companies/${cid}/settings/factory`))) await createDoc(`companies/${cid}/settings/factory`, { name: p.name, orderPrefix: p.orderPrefix, firstOrderNo: 1001, leadDays: 7, vatRegistered: false });
  return p.name;
}

// Ask the feed to run now, so an order sent from the till is on the portal at once and not at the next five minutes.
// Here, where this site holds both databases' keys; otherwise the Production Manager's site is asked (it answers with
// counts only, and runs nothing but the same sync its own schedule runs). Never fails the caller: null when not reached.
const here = () => !!(String(process.env.FIREBASE_SERVICE_ACCOUNT || '').trim() && String(process.env.FACTORY_SERVICE_ACCOUNT || process.env.COUCHPOTATO_SERVICE_ACCOUNT || '').trim());
export const PORTAL_FEED_URL = () => process.env.PORTAL_FEED_URL || 'https://bellville-production.netlify.app/.netlify/functions/pos-portal-feed';
export async function pokePortal({ full = false, ms = 4500 } = {}) {
  try {
    if (here()) { const { runPortalFeed } = await import('./portal-feed.mjs'); return await runPortalFeed({ full }); }
    const r = await fetch(PORTAL_FEED_URL(), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ full: !!full }), signal: AbortSignal.timeout(ms) });
    const j = await r.json().catch(() => null);
    return j && j.ok ? j : null;
  } catch (e) { console.error('portal feed not reached:', e.message); return null; }
}
