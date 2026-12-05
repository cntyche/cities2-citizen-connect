import { codeForKind, nameForKind, codeForRelation, nameForRelation } from './codes.js';
import { statements } from '../services/common.js';

const caches = new WeakMap();
const cacheFor = db => {
  let cache = caches.get(db);
  if (!cache) { cache = { city: new Map(), timeline: new Map(), session: new Map(), subject: new Map(), capture: new Map(), scan: new Map() }; caches.set(db, cache); }
  return cache;
};
const one = (db, table, key, cacheName) => {
  if (!key) return undefined;
  // Rows contain mutable metadata. Cache the prepared lookup, not a row whose
  // last_seen or completion fields could be stale after another connection writes.
  return statements(db)(`SELECT * FROM ${table} WHERE ${cacheName === 'city' ? 'city_key' : cacheName === 'timeline' ? 'timeline_key' : cacheName === 'session' ? 'session_key' : cacheName === 'subject' ? 'subject_key' : cacheName === 'capture' ? 'capture_key' : 'scan_key'}=?`).get(key);
};
export const city = (db, key) => one(db, 'cities', key, 'city');
export const timeline = (db, key) => one(db, 'timelines', key, 'timeline');
export const session = (db, key) => one(db, 'sessions', key, 'session');
export const subject = (db, key) => one(db, 'subjects', key, 'subject');
export const capture = (db, key) => one(db, 'captures', key, 'capture');
export const scan = (db, key) => one(db, 'scans', key, 'scan');
export const forget = (db, type, key) => cacheFor(db)[type]?.delete(key);
export const toPublicSubject = row => row && ({ ...row, id: row.subject_key, timeline_id: row.timeline_key, session_id: row.session_key, kind: nameForKind(row.kind) });
export { codeForKind, nameForKind, codeForRelation, nameForRelation };
