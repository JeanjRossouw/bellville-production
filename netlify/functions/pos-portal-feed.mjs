// Retail POS → the Production Manager's portals (lib/portal-feed.mjs), every five minutes. The till also runs the
// same feed itself right after Send to factory (lib/portal-link.mjs), so an order is on the portal at once; this
// schedule is the safety net, and carries back what the factory did on the portal.
//
// A timed function cannot be called by its address on Netlify (the answer is 403), so nothing calls this one.
//
// Env: FACTORY_SERVICE_ACCOUNT (the POS and factory database; COUCHPOTATO_SERVICE_ACCOUNT also serves) and
// FIREBASE_SERVICE_ACCOUNT (the Production Manager's database). This repo deploys to more than one site and the
// schedule fires on each: the feed works where both keys are set, which must be the till's own site
// (factorymanager-za), so that Send to factory can run it too. Elsewhere it answers "not configured" and does nothing.
import { runPortalFeed } from './lib/portal-feed.mjs';

export const config = { schedule: '*/5 * * * *' };
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (status, body) => ({ statusCode: status, headers: { 'Content-Type': 'application/json', ...CORS }, body: JSON.stringify(body) });

export const handler = async (event) => {
  if (event && event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: CORS, body: '' };
  const missing = [String(process.env.FIREBASE_SERVICE_ACCOUNT || '').trim() ? '' : 'FIREBASE_SERVICE_ACCOUNT', String(process.env.FACTORY_SERVICE_ACCOUNT || process.env.COUCHPOTATO_SERVICE_ACCOUNT || '').trim() ? '' : 'FACTORY_SERVICE_ACCOUNT'].filter(Boolean);
  if (missing.length) return json(200, { ok: false, configured: false, error: 'Portal feed not configured on this site: ' + missing.join(', ') + ' not set' });
  let b = {}; try { b = JSON.parse((event && event.body) || '{}') || {}; } catch (e) { b = {}; }
  try { const out = await runPortalFeed({ full: b.full === true }); if (out.wrote) console.log('portal feed', JSON.stringify(out)); return json(200, out); }
  catch (e) { console.error('pos-portal-feed failed:', e); return json(500, { ok: false, error: 'The portal feed failed: ' + String(e.message).slice(0, 200) }); }
};
