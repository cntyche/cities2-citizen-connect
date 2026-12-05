// One simulated game day of city metrics: replays the corpus city capture 24 times (one per
// game hour, money/population nudged so every hour differs), calls analytics.summarize after
// each capture like the routes do, then reports daily aggregate/report versions and the space
// used by every table that holds rows. Works on any schema that keeps the public factories.
// Usage: node tools/bench/day-replay.mjs [--corpus artifacts/bench/corpus.ndjson.gz] [--keep]
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { options, scratch, removeScratch, readCorpus, bindSessions, retarget, load, mib, pageBytes, count } from './lib.mjs';
import { readPageStats } from './page-stats.mjs';

const opt = options({ corpus: 'artifacts/bench/corpus.ndjson.gz' });
delete process.env.OPENAI_API_KEY;
const { openDatabase } = await load('backend/db.js');
const { createIngestion } = await load('backend/services/ingestion.js');
const { createIdentity } = await load('backend/services/identity.js');
const { createAnalytics } = await load('backend/services/analytics.js');
const { defaults } = await load('backend/config.js');
const { header, captures } = readCorpus(opt.corpus), dir = scratch('day');
const HOUR = 262144 / 24;
try {
  const db = openDatabase(path.join(dir, 'day.db'));
  const identity = createIdentity(db, () => defaults), bindings = bindSessions(identity, header), ingestion = createIngestion(db, identity);
  const analytics = createAnalytics(db, () => defaults, () => ({ id: null, status: 'skipped' }), () => {});
  const city = captures.find(c => c.kind === 'city')?.payload;
  if (!city) throw new Error('语料中没有城市批次');
  const timeline = bindings.get(city.sessionId).timelineId, before = pageBytes(db);
  let summarizeMax = 0;
  const started = performance.now();
  for (let hour = 0; hour < 24; hour++) {
    const p = structuredClone(retarget(city, bindings)), shift = Math.round(hour * HOUR);
    Object.assign(p, { captureId: randomUUID(), messageId: randomUUID(), frameStart: city.frameStart + shift, frameEnd: city.frameEnd + shift, gameTime: `${String(hour).padStart(2, '0')}:06:00` });
    for (const m of p.metrics) {
      m.evidenceId = `${p.captureId}:${m.metricKey}:${m.parameter}`;
      m.observedAt = { ...m.observedAt, frame: p.frameEnd, gameTime: p.gameTime };
      if (typeof m.value === 'number' && (m.metricKey === 'money' || m.metricKey === 'population')) { m.value += m.metricKey === 'money' ? hour * 1000 : hour; m.rawValue = m.value; }
    }
    await ingestion.ingest(p);
    const t = performance.now(); analytics.summarize(timeline, p.gameDate); summarizeMax = Math.max(summarizeMax, performance.now() - t);
  }
  const totalMs = performance.now() - started;
  const owners = new Map(db.prepare('SELECT name, tbl_name FROM sqlite_schema').all().map(r => [r.name, r.tbl_name]));
  const perTable = new Map();
  const { source: spaceAccounting, rows: stats } = readPageStats(db);
  for (const s of stats) { const t = owners.get(s.name) || s.name; perTable.set(t, (perTable.get(t) || 0) + s.bytes); }
  const rows = [...perTable].map(([table, bytes]) => ({ table, rows: count(db, table), MiB: mib(bytes) })).filter(r => r.rows).sort((a, b) => b.MiB - a.MiB);
  console.log(JSON.stringify({ cityCaptures: 24, metricsPerCapture: city.metrics.length, aggregateVersions: count(db, 'daily_aggregates'), reports: count(db, 'reports'), grewMiB: mib(pageBytes(db) - before), summarizeMaxMs: Math.round(summarizeMax), totalSec: +(totalMs / 1000).toFixed(1), spaceAccounting }));
  console.table(rows.slice(0, 12));
  analytics.stop?.(); db.close();
} finally { if (!opt.keep) removeScratch(dir); else console.log('scratch kept:', dir); }
