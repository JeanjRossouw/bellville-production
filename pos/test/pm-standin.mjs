// The Production Manager's Firebase, replaced in the browser tests by a stand-in: one shared store on window.__fb,
// seeded per page. Served in place of the three Firebase SDK files (see bellville-portal.test.mjs).
export const APP = `export function initializeApp(cfg, name) { return { name: name || '[DEFAULT]' }; }
export function deleteApp() { return Promise.resolve(); }`;
export const AUTH = `const fb = () => window.__fb;
const notify = () => fb().listeners.forEach(cb => setTimeout(() => cb(fb().current), 0));
export function getAuth(app) { return { app: app || { name: '[DEFAULT]' } }; }
const main = (a) => !a || !a.app || a.app.name === '[DEFAULT]';
export async function signInWithEmailAndPassword(a, email, pw) { const u = fb().users[email]; if (!u || u.password !== pw) throw Object.assign(new Error('bad'), { code: 'auth/invalid-credential' }); if (main(a)) { fb().current = { uid: u.uid, email }; notify(); } return { user: { uid: u.uid, email } }; }
export async function createUserWithEmailAndPassword(a, email, pw) { if (fb().users[email]) throw Object.assign(new Error('in use'), { code: 'auth/email-already-in-use' }); const uid = 'u' + Object.keys(fb().users).length + Date.now().toString(36); fb().users[email] = { uid, password: pw }; if (main(a)) { fb().current = { uid, email }; notify(); } return { user: { uid, email } }; }
export async function signOut(a) { if (main(a)) { fb().current = null; notify(); } }
export function onAuthStateChanged(a, cb) { fb().listeners.push(cb); setTimeout(() => cb(fb().current), 0); return () => {}; }
export async function signInAnonymously() { throw new Error('no anonymous sign-in here'); }`;
export const STORE = `const fb = () => window.__fb;
const clone = (x) => x == null ? x : JSON.parse(JSON.stringify(x));
const snap = (path) => ({ exists: () => fb().docs[path] != null, data: () => clone(fb().docs[path]), id: path.split('/').pop(), metadata: { fromCache: false, hasPendingWrites: false } });
export function getFirestore(app) { return { app: app || { name: '[DEFAULT]' } }; }
export function doc(db, coll, id) { return { path: coll + '/' + id }; }
export function collection(db, coll) { return { path: coll }; }
export async function setDoc(ref, data, opts) { fb().docs[ref.path] = opts && opts.merge ? { ...(fb().docs[ref.path] || {}), ...clone(data) } : clone(data); fb().writes.push(ref.path); (fb().subs[ref.path] || []).forEach(cb => setTimeout(() => cb(snap(ref.path)), 0)); }
export async function getDoc(ref) { return snap(ref.path); }
export async function deleteDoc(ref) { delete fb().docs[ref.path]; }
const qsnap = (coll) => { const docs = Object.keys(fb().docs).filter(k => k.startsWith(coll + '/') && k.split('/').length === 2).map(k => snap(k)); return { docs, size: docs.length, empty: !docs.length, forEach: (f) => docs.forEach(f), docChanges: () => [], metadata: { fromCache: false, hasPendingWrites: false } }; };
export function onSnapshot(ref, cb) { const isColl = !ref.path.includes('/'); (fb().subs[ref.path] = fb().subs[ref.path] || []).push(isColl ? (() => cb(qsnap(ref.path))) : cb); setTimeout(() => cb(isColl ? qsnap(ref.path) : snap(ref.path)), 0); return () => {}; }
export async function enableIndexedDbPersistence() {}`;

