// Retail POS → the Production Manager's portals (lib/portal-feed.mjs): every five minutes, and at once when the
// till asks (it posts here after Send to factory, so the order is on the portal straight away).
//
// Anyone may call it: it takes nothing from the caller but "check the way back now too" (and that no sooner than
// every 20 seconds), runs the same sync the schedule runs, and answers with counts only.
//
// Env: FIREBASE_SERVICE_ACCOUNT (the Production Manager's database) and FACTORY_SERVICE_ACCOUNT or
// COUCHPOTATO_SERVICE_ACCOUNT (the POS and factory database). This repo deploys to more than one site; the feed
// works where both are set (the Production Manager's site, which has them for the Couch Potato feed).
import { runPortalFeed } from './lib/portal-feed.mjs';

export const config = { schedule: '*/5 * * * *' };
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (status, body) => ({ statusCode: status, headers: { 'Content-Type': 'application/json', ...CORS }, body: JSON.stringify(body) });

export const handler = async (event) => {
  if (event && event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: CORS, body: '' };
  const missing = [String(process.env.FIREBASE_SERVICE_ACCOUNT || '').trim() ? '' : 'FIREBASE_SERVICE_ACCOUNT', String(process.env.FACTORY_SERVICE_ACCOUNT || process.env.COUCHPOTATO_SERVICE_ACCOUNT || '').trim() ? '' : 'FACTORY_SERVICE_ACCOUNT'].filter(Boolean);
  if (missing.length) return json(200, { ok: false, configured: false, error: 'Portal feed not configured on this site: ' + missing.join(', ') + ' not set' });
  let b = {}; try { b = JSON.parse((event && event.body) || '{}') || {}; } catch (e) { b = {}; }
  try { return json(200, await runPortalFeed({ full: b.full === true })); }
  catch (e) { console.error('pos-portal-feed failed:', e); return json(500, { ok: false, error: 'The portal feed failed: ' + String(e.message).slice(0, 200) }); }
};
