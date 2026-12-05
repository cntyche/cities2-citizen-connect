// Times content.processTimeline (microtalk posts + commenter selection) on a replayed
// scratch database. Stage 1 always commits each post and its comments atomically;
// the old --transaction flag is now redundant and retained for command compatibility.
// Usage: node tools/bench/content-timing.mjs --corpus artifacts/bench/corpus.ndjson.gz
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { options, scratch, removeScratch, readCorpus, retarget, load, count } from './lib.mjs';

const opt = options({ corpus: 'artifacts/bench/corpus.ndjson.gz', rounds: '10' });
delete process.env.OPENAI_API_KEY;
const { openDatabase } = await load('backend/db.js');
const { createServer } = await load('backend/server.js');
const { header, captures } = readCorpus(opt.corpus), dir = scratch('content'), file = path.join(dir, 'content.db');
let db, server;
try {
  db = openDatabase(file); server = createServer({ db });
  assert.equal(server.v1.writer.file, true, 'benchmark requires the real file-backed writer');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`, bindings = new Map();
  await server.v1.writer.call('derived.pause');
  for (const s of header.sessions) {
    const response = await fetch(`${base}/collector/hello`, { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({sessionId:s.sessionKey,cityName:s.cityName,supportedSchemas:[3],worldLoaded:true,capabilities:s.capabilities||{}}) });
    bindings.set(s.sessionKey, await response.json());
  }
  for (const c of captures) {
    const response = await fetch(`${base}/collector/captures`, { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(retarget(c.payload,bindings)) });
    if (!response.ok) throw new Error(`capture HTTP ${response.status}`);
  }
  const timelines = [...bindings.values()].map(b => b.timelineId), rounds = [];
  for (let i = 0; i < Number(opt.rounds); i++) {
    const before = count(db, 'posts'); const t = performance.now();
    for (const timeline of timelines) await server.v1.writer.call('content.processTimeline', { timelineId: timeline });
    const ms = performance.now() - t, made = count(db, 'posts') - before;
    if (!made) break;
    rounds.push({ round: i + 1, posts: made, ms: Math.round(ms), msPerPost: Math.round(ms / made), workerPath: true });
  }
  const result = { chirps: count(db, 'source_chirps'), posts: count(db, 'posts'), comments: count(db, 'comments'), bundles: count(db, 'context_bundles'), transaction: true, transactionScope: 'post', workerPath: server.v1.writer.file, writer: server.v1.writer.status(), httpMainThreadContent: false, legacyTransactionFlag: Boolean(opt.transaction), measurement: 'round-trip writer RPC; one post and its comments per transaction, yielding between posts; automatic derived work paused', rounds };
  console.log(JSON.stringify(result));
  console.table(rounds);
  if (opt.out) fs.writeFileSync(opt.out, JSON.stringify(result, null, 2));
  if (opt.snapshot) {
    const tables = ['posts','comments','context_bundles','content_mentions','ai_jobs'];
    const snapshot = Object.fromEntries(tables.map(table => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
    snapshot.foreignKeyViolations = db.prepare('PRAGMA foreign_key_check').all();
    fs.writeFileSync(opt.snapshot, JSON.stringify(snapshot, null, 2));
  }
} finally {
  if (server) { await new Promise(resolve => server.close(resolve)); await server.writerShutdown; }
  db?.close();
  if (!opt.keep) removeScratch(dir); else console.log('scratch kept:', dir);
}
