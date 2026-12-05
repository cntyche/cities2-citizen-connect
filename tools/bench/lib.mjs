// Shared helpers for tools/bench. Source databases are never opened for writing:
// they are copied together with -wal/-shm into a temporary folder first.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const load = relative => import(pathToFileURL(path.join(root, relative)).href);

export function options(defaults = {}) {
  const result = { ...defaults }, argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const key = argv[i].slice(2), next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) result[key] = true; else { result[key] = next; i++; }
  }
  return result;
}

export function scratch(label) { const root=path.join(os.tmpdir(),'citizen-connect');fs.mkdirSync(root,{recursive:true});return fs.mkdtempSync(path.join(root, `skyline-bench-${label}-`)); }
export function removeScratch(dir) { if(dir)console.log('scratch retained:',dir); }

export function copyDatabase(file, dir) {
  const source = path.resolve(file);
  if (!fs.existsSync(source)) throw new Error(`数据库不存在：${source}`);
  for (const suffix of ['', '-wal', '-shm']) if (fs.existsSync(source + suffix)) fs.copyFileSync(source + suffix, path.join(dir, path.basename(source) + suffix));
  return path.join(dir, path.basename(source));
}

export function readCorpus(file) {
  const lines = gunzipSync(fs.readFileSync(path.resolve(file))).toString('utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
  const header = lines.find(line => line.type === 'header');
  if (!header) throw new Error('语料缺少 header 行');
  return { header, captures: lines.filter(line => line.type === 'capture') };
}

// Creates the corpus sessions through the public hello() path and returns a
// sessionKey -> { cityKey, timelineId } map, so replays work on any schema version.
export function bindSessions(identity, header) {
  const bindings = new Map();
  for (const s of header.sessions) {
    const r = identity.hello({ sessionId: s.sessionKey, cityName: s.cityName, supportedSchemas: [s.capabilities?.schema === 4 ? 4 : 3], modVersion:s.modVersion, worldLoaded: true, capabilities: s.capabilities || {} });
    bindings.set(s.sessionKey, { cityKey: r.cityKey, timelineId: r.timelineId });
  }
  return bindings;
}
export const retarget = (payload, bindings) => ({ ...payload, ...bindings.get(payload.sessionId) });

export const mib = bytes => +(bytes / 1048576).toFixed(2);
export const pageBytes = db => db.prepare('PRAGMA page_count').get().page_count * db.prepare('PRAGMA page_size').get().page_size;
export const tableExists = (db, name) => Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type IN ('table','view') AND name=?").get(name));
export function count(db, ...names) { for (const name of names) if (tableExists(db, name)) return db.prepare(`SELECT COUNT(*) n FROM "${name}"`).get().n; return null; }
export function quantiles(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b), at = p => v.length ? +v[Math.min(v.length - 1, Math.floor((v.length - 1) * p))].toFixed(2) : null;
  return { n: v.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: v.length ? +v.at(-1).toFixed(2) : null };
}
export function median(fn, runs = 3) { const times = []; let out; for (let i = 0; i < runs; i++) { const t = performance.now(); out = fn(); times.push(performance.now() - t); } return { ms: +times.sort((a, b) => a - b)[Math.floor(runs / 2)].toFixed(1), out }; }
export async function medianAsync(fn, runs = 3) { const times = []; let out; for (let i = 0; i < runs; i++) { const t = performance.now(); out = await fn(); times.push(performance.now() - t); } return { ms: +times.sort((a, b) => a - b)[Math.floor(runs / 2)].toFixed(1), out }; }
