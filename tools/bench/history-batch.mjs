// Reuse accepted scale fixtures, copying them before HTTP setup. Never rebuild
// or modify the original fixture databases, corpus, or golden responses.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { options, scratch, copyDatabase, readCorpus, medianAsync } from './lib.mjs';
import { openDatabase } from '../../backend/db.js';
import { createServer } from '../../backend/server.js';
import { history } from '../../backend/store/read.js';

const opt = options({ fixtures: 'artifacts/bench/history-fixtures.json', corpus: 'artifacts/bench/corpus.ndjson.gz' });
assert.ok(opt.out, '--out required');
delete process.env.OPENAI_API_KEY;
const { captures } = readCorpus(opt.corpus);
const key = captures.find(c => c.domain === 'building' && c.payload.objects.some(o => o.kind === 'building' && o.relationsComplete)).payload.objects.find(o => o.kind === 'building' && o.relationsComplete).subjectId;
const results = [];
for (const fixture of JSON.parse(fs.readFileSync(opt.fixtures, 'utf8')).results) {
  const dir = scratch('history-batch'), file = copyDatabase(path.join(fixture.scratch, 'scale.db'), dir);
  const db = openDatabase(file), original = db.prepare.bind(db);
  let queries = 0;
  db.prepare = sql => { const statement = original(sql); return new Proxy(statement, { get(target, name) { const value = target[name]; return typeof value === 'function' ? (...args) => { if (['get', 'all', 'run'].includes(name)) queries++; return value.apply(target, args); } : value; } }); };
  const server = createServer({ db });
  try {
    await server.v1.writer.call('derived.pause');
    const subject = db.prepare('SELECT c.city_key,t.timeline_key FROM subjects s JOIN timelines t ON t.id=s.timeline JOIN cities c ON c.id=t.city WHERE s.subject_key=?').get(key);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}/api/v1/cities/${encodeURIComponent(subject.city_key)}/timelines/${encodeURIComponent(subject.timeline_key)}/buildings/${encodeURIComponent(key)}/history`;
    const samples = [];
    const measured = await medianAsync(async () => { const t = performance.now(), res = await fetch(url), body = await res.json(); assert.equal(res.status, 200); samples.push(performance.now() - t); return body; });
    queries = 0;
    const direct = history(db, key, subject.timeline_key, Number.MAX_SAFE_INTEGER, 50, '');
    const queryCount = queries;
    assert.equal(measured.out.items.length, fixture.buildingRows);
    results.push({ cycles: fixture.cycles, rows: measured.out.items.length, medianMs: measured.ms, samplesMs: samples, queryCount, response: measured.out, direct: JSON.parse(JSON.stringify(direct)), scratch: dir });
  } finally { await new Promise(resolve => server.close(resolve)); await server.writerShutdown; db.close(); }
}
if (opt.compare) {
  const before = JSON.parse(fs.readFileSync(opt.compare, 'utf8'));
  const stable = ({ asOf, ...body }) => body;
  for (let i = 0; i < results.length; i++) { assert.deepEqual(stable(results[i].response), stable(before.results[i].response)); assert.deepEqual(results[i].direct, before.results[i].direct); }
}
const result = { results, ratio: +(results[1].medianMs / results[0].medianMs).toFixed(3), exactComparison: opt.compare || null };
fs.mkdirSync(path.dirname(opt.out), { recursive: true });
fs.writeFileSync(opt.out, JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ...result, results: results.map(({ response, direct, ...row }) => row) }));
