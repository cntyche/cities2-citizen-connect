// I1 after the single-writer change: measure serial ingestion RPCs into a fresh
// file DB. Derived work is paused for the timed interval, then resumed/drained.
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { openDatabase } from '../../backend/db.js';
import { createV1 } from '../../backend/routes/v1.js';
import { options, scratch, readCorpus, retarget, quantiles } from './lib.mjs';

const opt = options({ corpus: 'artifacts/bench/corpus.ndjson.gz' });
delete process.env.OPENAI_API_KEY;
const dir = scratch('writer-ingest'), db = openDatabase(path.join(dir, 'ingest.db')), app = createV1(db);
try {
  assert.equal(app.writer.file, true);
  const { header, captures } = readCorpus(opt.corpus), bindings = new Map();
  for (const session of header.sessions) bindings.set(session.sessionKey, await app.identity.hello({ sessionId: session.sessionKey, cityName: session.cityName, supportedSchemas: [session.capabilities?.schema===4?4:3], worldLoaded: true, capabilities: session.capabilities || {} }));
  await app.writer.call('derived.pause');
  const writerPragmas = await app.writer.call('writer.inspect'), per = new Map(), start = performance.now();
  for (const capture of captures) {
    const started = performance.now();
    await app.ingestion.ingest(retarget(capture.payload, bindings));
    const key = `${capture.kind}/${capture.domain ?? '-'}`;
    (per.get(key) || per.set(key, []).get(key)).push(performance.now() - started);
  }
  const totalMs = performance.now() - start, drainStart = performance.now();
  await app.writer.call('derived.resume'); await app.writer.call('derived.drain');
  const result = {
    captures: captures.length, totalMs: +totalMs.toFixed(2), capturesPerSecond: +(captures.length * 1000 / totalMs).toFixed(2),
    drainMs: +(performance.now() - drainStart).toFixed(2), workerPath: app.writer.file, writer: app.writer.status(), writerPragmas,
    measurement: 'serial Promise RPC round-trips; no HTTP; real file writer NORMAL; derived work excluded from ingestion time and drained separately',
    perKind: [...per].map(([kind, values]) => ({ kind, ...quantiles(values) })),
  };
  console.log(JSON.stringify(result));
  if (opt.out) fs.writeFileSync(opt.out, JSON.stringify(result, null, 2));
} finally { await app.stop(); db.close(); console.log('scratch kept:', dir); }
