import { randomUUID } from 'node:crypto';
export const id = () => randomUUID();
export const now = () => new Date().toISOString();
export const parse = (text, fallback = null) => text == null ? fallback : JSON.parse(text);
const connectionStatements = new WeakMap();
// Only completed synchronous operations may share a statement. Iteration must
// prepare a separate statement and retain it until the iterator is finished.
export function statements(db) {
  let prepare = connectionStatements.get(db);
  if (!prepare) {
    const cache = new Map();
    prepare = sql => {
      let operations = cache.get(sql);
      if (!operations) {
        const statement = db.prepare(sql);
        operations = Object.freeze({ get: statement.get.bind(statement), all: statement.all.bind(statement), run: statement.run.bind(statement) });
        cache.set(sql, operations);
      }
      return operations;
    };
    connectionStatements.set(db, prepare);
  }
  return prepare;
}
export function fail(message, status = 422, code = 'invalid_contract', details) { throw Object.assign(new Error(message), { status, code, details }); }
export function transaction(db, fn) { db.exec('BEGIN IMMEDIATE'); try { const value = fn(); db.exec('COMMIT'); return value; } catch (error) { db.exec('ROLLBACK'); throw error; } }
export const finite = v => typeof v === 'number' && Number.isFinite(v);
export function page(items, limit = 50, quality = {}) { const more = items.length > limit; const rows = items.slice(0, limit); return { items: rows, nextCursor: more ? String(rows.at(-1).id) : null, asOf: now(), quality }; }
export function detail(data, quality = {}) { if (!data) fail('记录不存在', 404, 'not_found'); return { data, asOf: now(), quality }; }
