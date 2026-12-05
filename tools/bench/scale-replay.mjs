// Grows a scratch database by replaying the corpus scan pages N extra times (new capture
// and scan IDs, frames shifted by half a game day, dynamic fields jittered by ±3%), then
// times the read paths through the HTTP API (stable contract) and, when available, the
// service functions. Reports storage growth per cycle and a full-city extrapolation.
// Usage: node tools/bench/scale-replay.mjs --corpus artifacts/bench/corpus.ndjson.gz --cycles 20
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { options, scratch, removeScratch, readCorpus, bindSessions, retarget, load, pageBytes, mib, count, medianAsync } from './lib.mjs';

const opt = options({ corpus: 'artifacts/bench/corpus.ndjson.gz', cycles: '20' });
const cycles = Number(opt.cycles), HALF_DAY = 131072, SCAN_DOMAINS = new Set(['building', 'road', 'company', 'tenancy', 'district', 'transport']);
const DYNAMIC = ['trafficRaw', 'landValue', 'rent', 'income', 'profit', 'worth', 'wagePaid', 'rentPaid', 'taxPaid', 'customers', 'waitingPassengers', 'passengers'];
delete process.env.OPENAI_API_KEY;
const { openDatabase } = await load('backend/db.js');
const { createIngestion } = await load('backend/services/ingestion.js');
const { createIdentity } = await load('backend/services/identity.js');
const { defaults } = await load('backend/config.js');
const { header, captures } = readCorpus(opt.corpus), dir = scratch('scale'), file = path.join(dir, 'scale.db');
const jitter = (v, k) => typeof v === 'number' ? Math.round(v * (1 + 0.03 * Math.sin(k * 7.13 + v))) : v;
const shiftDate = (date, days) => { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
const scanTotals = {};
for (const c of captures) if (c.domain && c.payload.quality) { const q = c.payload.quality, t = scanTotals[c.domain] ||= { processed: 0, total: 0 }; t.processed = Math.max(t.processed, q.processed || 0); t.total = Math.max(t.total, q.total || 0); }
let bindings, server, db;
try {
  // Build phase (statement memo + NORMAL only to speed up construction; reads use a clean connection).
  const build = openDatabase(file,opt['page-size']?{pageSize:Number(opt['page-size'])}:undefined); build.exec('PRAGMA synchronous=NORMAL');
  const original = build.prepare.bind(build), memo = new Map();
  build.prepare = sql => { let s = memo.get(sql); if (!s) memo.set(sql, s = original(sql)); return s; };
  const identity = createIdentity(build, () => defaults); bindings = bindSessions(identity, header);
  const ingestion = createIngestion(build, identity), growth = [], byDomain = new Map();
  const payloadTotal = build.prepare('SELECT COALESCE(SUM(length(payload)), 0) bytes FROM capture_parts');
  const messageColumn = build.prepare('PRAGMA table_info(capture_parts)').all().some(c => c.name === 'message_key') ? 'message_key' : 'message_id';
  const payloadPart = build.prepare(`SELECT COALESCE(length(payload), 0) bytes FROM capture_parts WHERE ${messageColumn}=?`);
  for (let cycle = 0; cycle <= cycles; cycle++) {
    const before = pageBytes(build), payloadBefore = payloadTotal.get().bytes, t0 = performance.now(), scanIds = new Map();
    for (const c of captures) {
      if (cycle > 0 && !SCAN_DOMAINS.has(c.domain)) continue;
      const p = cycle === 0 ? retarget(c.payload, bindings) : retarget(structuredClone(c.payload), bindings);
      if (cycle > 0) {
        const d = cycle * HALF_DAY;
        Object.assign(p, { captureId: randomUUID(), messageId: randomUUID(), frameStart: p.frameStart + d, frameEnd: p.frameEnd + d, gameDate: shiftDate(p.gameDate, Math.floor(cycle / 2)) });
        if (p.quality?.scanId) { if (!scanIds.has(c.domain)) scanIds.set(c.domain, randomUUID()); p.quality.scanId = scanIds.get(c.domain); }
        for (const o of p.objects) { o.observedFrame += d; const x = o.data || {}; for (const f of DYNAMIC) if (typeof x[f] === 'number') x[f] = jitter(x[f], cycle); for (const f of ['tenantsObservedFrame', 'tenantsScanStartFrame']) if (typeof x[f] === 'number') x[f] += d; }
        for (const r of p.relations) if (typeof r.observedFrame === 'number') r.observedFrame += d;
        for (const row of p.tenancy || []) { for (const f of ['observedFrame', 'scanStartFrame']) if (typeof row[f] === 'number') row[f] += d; if (typeof row.rent === 'number') row.rent = jitter(row.rent, cycle); }
      }
      const b0 = pageBytes(build), p0 = payloadPart.get(p.messageId)?.bytes || 0; await ingestion.ingest(p);
      if (cycle > 0) {
        const domain = byDomain.get(c.domain) || { bytes: 0, payload: 0 };
        domain.bytes += pageBytes(build) - b0;
        domain.payload += (payloadPart.get(p.messageId)?.bytes || 0) - p0;
        byDomain.set(c.domain, domain);
      }
    }
    const bytes = pageBytes(build) - before, payload = payloadTotal.get().bytes - payloadBefore;
    growth.push({ cycle, captures: count(build, 'captures'), observations: count(build, 'observations', 'subject_snapshots'), states: count(build, 'states', 'subject_states'), addedMiB: mib(bytes), rawPayloadMiB: mib(payload), structuredMiB: mib(bytes - payload), sec: +((performance.now() - t0) / 1000).toFixed(1) });
  }
  build.close();
  console.table(growth);
  let fullCityBytes = 0, fullCityPayload = 0;
  const domains = [...byDomain].map(([domain, { bytes, payload }]) => {
    const t = scanTotals[domain] || {}, per = bytes / Math.max(1, cycles), raw = payload / Math.max(1, cycles), factor = t.processed ? t.total / t.processed : null;
    if (factor !== null) { fullCityBytes += per * factor; fullCityPayload += raw * factor; }
    return { domain, MiBPerCycle: mib(per), rawPayloadMiBPerCycle: mib(raw), structuredMiBPerCycle: mib(per - raw), sampled: t.processed ?? null, cityTotal: t.total ?? null, fullCityMiBPerCycle: factor === null ? null : mib(per * factor), fullCityRawPayloadMiBPerCycle: factor === null ? null : mib(raw * factor), fullCityStructuredMiBPerCycle: factor === null ? null : mib((per - raw) * factor) };
  });
  console.table(domains);
  const fullCity = { totalMiB: mib(fullCityBytes), rawPayloadMiB: mib(fullCityPayload), structuredMiB: mib(fullCityBytes - fullCityPayload) };
  console.log('full-city MiB per 12-game-hour cycle (extrapolated):', JSON.stringify(fullCity));

  // Read phase on a clean connection.
  db = openDatabase(file); const timings = [];
  const first = (kind, domain) => captures.find(c => c.domain === domain && c.payload.objects.some(o => o.kind === kind && o.relationsComplete))?.payload.objects.find(o => o.kind === kind && o.relationsComplete)?.subjectId;
  const building = first('building', 'building'), road = first('road', 'road'), district = first('district', 'district');
  const binding = bindings.get(captures.find(c => c.domain === 'building').payload.sessionId);
  const fn = async (label, call) => { try { const r = await medianAsync(call); timings.push({ path: label, ms: r.ms }); } catch (error) { timings.push({ path: label, ms: null, note: error.message.slice(0, 60) }); } };
  const { subjectAt } = await load('backend/services/context.js').catch(() => ({}));
  const { mapLayers } = await load('backend/services/map.js').catch(() => ({}));
  const { districtStatistics } = await load('backend/services/districts.js').catch(() => ({}));
  const { createAnalytics } = await load('backend/services/analytics.js').catch(() => ({}));
  const analytics = createAnalytics?.(db, () => defaults, () => ({ status: 'skipped' }), () => {});
  await fn('fn subjectAt(building)', () => subjectAt(db, building, Number.MAX_SAFE_INTEGER, binding.timelineId));
  await fn('fn mapLayers(5000)', () => mapLayers(db, binding.timelineId, Number.MAX_SAFE_INTEGER, 5000));
  await fn('fn districtStatistics', () => districtStatistics(db, binding.timelineId));
  for (const board of ['building-rent', 'company-profit', 'road-pressure']) await fn(`fn ranking ${board}`, () => analytics.ranking(binding.timelineId, board));
  await fn('fn landValues', () => analytics.landValues(binding.timelineId));
  analytics?.stop?.();
  const { createServer } = await load('backend/server.js');
   server = createServer({ db }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
   // A newly started writer restores pending chirps/days. Let that required work
   // finish before the steady read benchmark (HTTP/content concurrency is I2).
   await server.v1.writer.call('derived.drain');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/cities/${encodeURIComponent(binding.cityKey)}/timelines/${encodeURIComponent(binding.timelineId)}`;
   const enc = encodeURIComponent, http = async (label, url) => { let bytes = 0, utf8 = 0, features = null; const r = await medianAsync(async () => { const res = await fetch(url); const body = await res.text(); bytes = body.length; utf8 = Buffer.byteLength(body); if (label === 'GET map/layers') { const parsed = JSON.parse(body); features = parsed.items?.find(layer=>layer.kind==='entities')?.features?.length ?? null; } if (!res.ok) throw new Error(`HTTP ${res.status}`); }); timings.push({ path: label, ms: r.ms, KiB: +(bytes / 1024).toFixed(0), utf8Bytes: utf8, ...(features == null ? {} : {features}) }); };
  const endpoints = [['overview', '/overview'], ['citizens (all)', '/citizens?scope=all'], ['buildings', '/buildings'], ['building profile', `/buildings/${enc(building)}`], ['building history', `/buildings/${enc(building)}/history`], ['building tenants', `/buildings/${enc(building)}/tenants`], ['businesses', '/businesses'], ['map/layers', '/map/layers'], ['districts', '/districts'], ['district profile', `/districts/${enc(district)}`], ['road profile', `/roads/${enc(road)}`], ['rankings building-rent', '/rankings/building-rent'], ['rankings company-profit', '/rankings/company-profit'], ['rankings road-pressure', '/rankings/road-pressure'], ['land-values', '/land-values'], ['search', `/search?q=${enc('街')}`], ['feed', '/feed']];
  for (const [label, suffix] of endpoints) { try { await http(`GET ${label}`, base + suffix); } catch (error) { timings.push({ path: `GET ${label}`, ms: null, note: error.message }); } }
  await http('GET status', base.replace(/\/cities\/.*$/, '/status'));
  console.table(timings);
   const result = { corpus:opt.corpus, file, cycles, observations: count(db, 'observations', 'subject_snapshots'), dbMiB: mib(pageBytes(db)), growth, domains, fullCity, timings };
   console.log(JSON.stringify(result)); if(opt.out)fs.writeFileSync(opt.out,JSON.stringify(result,null,2));
} finally {
  if (server) await new Promise(resolve => server.close(resolve));
  try { db?.close(); } catch {}
  if (!opt.keep) removeScratch(dir); else console.log('scratch kept:', dir);
}
