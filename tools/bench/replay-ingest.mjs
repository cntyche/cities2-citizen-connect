// Replays a corpus through createIngestion() into a fresh scratch database and reports
// per-kind ingestion time. Defaults to FULL for a stable before/after baseline;
// --synchronous full|normal overrides this benchmark default.
// --cache-statements memoises db.prepare(sql) to emulate statement reuse on old code.
// Usage: node tools/bench/replay-ingest.mjs --corpus artifacts/bench/corpus.ndjson.gz
import path from 'node:path';
import { options, scratch, removeScratch, readCorpus, bindSessions, retarget, load, pageBytes, mib } from './lib.mjs';

const opt = options({ corpus: 'artifacts/bench/corpus.ndjson.gz', synchronous: 'full' });
const { openDatabase } = await load('backend/db.js');
const { createIngestion } = await load('backend/services/ingestion.js');
const { createIdentity } = await load('backend/services/identity.js');
const { defaults } = await load('backend/config.js');
const { header, captures } = readCorpus(opt.corpus), dir = scratch('ingest');
try {
  const db = openDatabase(path.join(dir, 'replay.db'));
  if (opt.synchronous === 'full' || opt.synchronous === 'normal') db.exec(`PRAGMA synchronous=${opt.synchronous.toUpperCase()}`);
  let prepares = 0, compiled = 0; const original = db.prepare.bind(db), cache = new Map();
  const compile = sql => { compiled++; return original(sql); };
  db.prepare = sql => { prepares++; if (!opt['cache-statements']) return compile(sql); let s = cache.get(sql); if (!s) cache.set(sql, s = compile(sql)); return s; };
  const identity = createIdentity(db, () => defaults), bindings = bindSessions(identity, header);
  const ingestion = createIngestion(db, identity), per = new Map(), start = performance.now();
  prepares = 0; compiled = 0;
  for (const c of captures) {
    const t = performance.now(); await ingestion.ingest(retarget(c.payload, bindings)); const ms = performance.now() - t;
    const key = `${c.kind}/${c.domain ?? '-'}`, e = per.get(key) || { n: 0, ms: 0, max: 0 }; e.n++; e.ms += ms; e.max = Math.max(e.max, ms); per.set(key, e);
  }
  const total = performance.now() - start;
  const summary = { captures: captures.length, totalMs: Math.round(total), prepareCalls: prepares, compiledStatements: compiled, synchronous: db.prepare('PRAGMA synchronous').get().synchronous, cacheStatements: Boolean(opt['cache-statements']), dbMiB: mib(pageBytes(db)) };
  console.log(JSON.stringify(summary));
  console.table([...per].map(([kind, e]) => ({ kind, n: e.n, avgMs: +(e.ms / e.n).toFixed(2), maxMs: +e.max.toFixed(1) })));
  db.close();
} finally { if (!opt.keep) removeScratch(dir); else console.log('scratch kept:', dir); }
