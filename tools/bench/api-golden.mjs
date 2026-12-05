// API regression snapshot. Replays the corpus through the real HTTP server (any schema
// version), then records normalised responses of the main read endpoints.
//   record:  node tools/bench/api-golden.mjs --out artifacts/bench/golden-v5.json
//   compare: node tools/bench/api-golden.mjs --compare artifacts/bench/golden-v5.json [--diff artifacts/bench/golden-diff.txt]
// Normalisation keeps corpus-stable identifiers (session, subject, capture) and replaces
// random ones; content endpoints whose commenter choice depends on random post IDs are
// reduced to their shape. Review every reported difference against the schema compatibility rules.
import fs from 'node:fs';
import path from 'node:path';
import { options, scratch, removeScratch, readCorpus, load } from './lib.mjs';

const opt = options({ corpus: 'artifacts/bench/corpus.ndjson.gz', settle: '3000' });
delete process.env.OPENAI_API_KEY;
const { openDatabase } = await load('backend/db.js');
const { createServer } = await load('backend/server.js');
const { header, captures } = readCorpus(opt.corpus), dir = scratch('golden');
const db = openDatabase(path.join(dir, 'golden.db')), server = createServer({ db });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const api = `http://127.0.0.1:${server.address().port}/api/v1`;
const VOLATILE = new Set(['asOf', 'cachedAt', 'updated_at', 'updatedAt', 'created_at', 'createdAt', 'measured_at', 'last_heartbeat', 'lastHeartbeat', 'lastBusinessData', 'processMemory', 'cpu', 'freeGiB', 'dbBytes', 'received_at', 'archived_at', 'next_attempt_at', 'lease_until', 'collected_at_utc']);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
let known = new Map();
const normalise = value => {
  if (Array.isArray(value)) return value.map(normalise);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().filter(k => !VOLATILE.has(k)).map(k => [k, normalise(value[k])]));
  if (typeof value === 'string') return value.replace(UUID, m => known.get(m.toLowerCase()) ?? '<uuid>');
  return value;
};
const shape = value => Array.isArray(value) ? { array: value.length, item: value.length ? shape(value[0]) : null } : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, shape(value[k])])) : typeof value;
const get = async suffix => { const res = await fetch(api + suffix); const text = await res.text(); let body; try { body = JSON.parse(text); } catch { body = text; } return { status: res.status, body }; };
try {
  const bindings = new Map();
  for (const s of header.sessions) {
    const res = await fetch(`${api}/collector/hello`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: s.sessionKey, cityName: s.cityName, supportedSchemas: [s.capabilities?.schema === 4 ? 4 : 3], worldLoaded: true, capabilities: s.capabilities || {} }) });
    const b = await res.json(); bindings.set(s.sessionKey, b);
    known.set(String(b.cityKey).toLowerCase(), '<city>'); known.set(String(b.timelineId).toLowerCase(), '<timeline>');
  }
  for (const s of header.sessions) known.set(s.sessionKey.toLowerCase(), '<session>');
  for (const c of captures) known.set(c.payload.captureId.toLowerCase(), `<capture:${c.payload.captureId.slice(0, 8)}>`);
  for (const c of captures) {
    const b = bindings.get(c.payload.sessionId);
    for (;;) { const res = await fetch(`${api}/collector/captures`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...c.payload, cityKey: b.cityKey, timelineId: b.timelineId }) }); await res.text(); if (res.status !== 503) { if (!res.ok) throw new Error(`capture HTTP ${res.status}`); break; } await new Promise(r => setTimeout(r, 25)); }
  }
  // The writer exposes a deterministic drain point for golden comparisons;
  // derived work still runs as one transaction per setImmediate unit.
  await server.v1.writer.call('derived.drain');
  await new Promise(r => setTimeout(r, Number(opt.settle)));
  // A slow FULL-sync replay can exceed the 20-second heartbeat deadline. Model
  // the live collector explicitly instead of normalising away online/stale state.
  const heartbeat = async () => {
    for (const s of header.sessions) {
      const res = await fetch(`${api}/collector/heartbeat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: s.sessionKey, worldLoaded: true }) });
      await res.text(); if (!res.ok) throw new Error(`heartbeat HTTP ${res.status}`);
    }
  };
  const pick = (kind, domain) => { for (const c of captures) if (!domain || c.domain === domain) for (const o of c.payload.objects) if (o.kind === kind && o.relationsComplete) return o.subjectId; return null; };
  const ids = { building: pick('building', 'building'), road: pick('road', 'road'), company: pick('company', 'company'), district: pick('district', 'district'), transport: pick('transport', 'transport'), household: pick('household'), citizen: pick('citizen') };
  const b = bindings.get(header.sessions[0].sessionKey), base = `/cities/${encodeURIComponent(b.cityKey)}/timelines/${encodeURIComponent(b.timelineId)}`, e = encodeURIComponent;
  const exact = [['status', '/status'], ['cities', '/cities'], ['timelines', `/cities/${e(b.cityKey)}/timelines`], ['overview', `${base}/overview`],
    ['citizens.sample', `${base}/citizens`], ['citizens.all', `${base}/citizens?scope=all`], ['households.all', `${base}/households?scope=all`], ['buildings', `${base}/buildings`], ['companies', `${base}/companies`], ['roads', `${base}/roads`], ['districts', `${base}/districts`], ['transport', `${base}/transport`], ['businesses', `${base}/businesses`],
    ...Object.entries(ids).filter(([, id]) => id).map(([kind, id]) => [`profile.${kind}`, `${base}/${{ building: 'buildings', road: 'roads', company: 'companies', district: 'districts', transport: 'transport', household: 'households', citizen: 'citizens' }[kind]}/${e(id)}`]),
    ['building.history', `${base}/buildings/${e(ids.building)}/history`], ['building.names', `${base}/buildings/${e(ids.building)}/names`], ['building.tenants', `${base}/buildings/${e(ids.building)}/tenants`], ['road.history', `${base}/roads/${e(ids.road)}/history`],
    ['map', `${base}/map/layers`], ['map.district', `${base}/map/layers?districtId=${e(ids.district)}`], ['land-values', `${base}/land-values`], ['metrics', `${base}/metrics?keys=population,money&limit=200`], ['metric-definitions', `${base}/metric-definitions`], ['reports', `${base}/reports`], ['search', `${base}/search?q=${e('街')}`], ['forecast', `${base}/forecasts?target=population&horizon=3`],
    ...['company-income', 'company-profit', 'company-worth', 'company-wages', 'company-rent', 'company-tax', 'company-customers', 'building-tenants', 'building-rent', 'building-issues', 'district-rent', 'district-land-value', 'district-population', 'district-company-profit', 'district-pollution', 'district-service', 'citizen-health', 'citizen-wellbeing', 'citizen-commute', 'citizen-participation', 'household-income', 'transport-waiting', 'transport-wait-time', 'transport-passengers', 'road-pressure'].map(board => [`ranking.${board}`, `${base}/rankings/${board}`])];
  const result = { corpus: path.basename(opt.corpus), recordedAt: new Date().toISOString(), ids, endpoints: {} };
  for (const [name, suffix] of exact) { if (name === 'status' || name === 'overview') await heartbeat(); const r = await get(suffix); if (name === 'forecast') delete r.body?.data?.runId; if (name === 'overview' && r.body?.data?.posts) r.body.data.posts = shape(r.body.data.posts); result.endpoints[name] = { status: r.status, body: normalise(r.body) }; }
  const feed = await get(`${base}/feed?limit=50`), post = feed.body?.items?.[0];
  result.endpoints['feed.shape'] = { status: feed.status, body: shape(feed.body), count: feed.body?.items?.length ?? null };
  if (post) for (const [name, suffix] of [['post.shape', `${base}/posts/${e(post.id)}`], ['post.comments.shape', `${base}/posts/${e(post.id)}/comments`], ['context.shape', `${base}/contexts/${e(post.context_id)}`]]) { const r = await get(suffix); result.endpoints[name] = { status: r.status, body: shape(r.body) }; }
  if (opt.compare) {
    const expected = JSON.parse(fs.readFileSync(path.resolve(opt.compare), 'utf8')), lines = [], summary = [];
    const diff = (a, b, at, out) => { if (out.length > 200) return; if (JSON.stringify(a) === JSON.stringify(b)) return; if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) { for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[k], b[k], `${at}${Array.isArray(a) ? `[${k}]` : `.${k}`}`, out); return; } out.push(`${at}: ${JSON.stringify(a)?.slice(0, 160)} -> ${JSON.stringify(b)?.slice(0, 160)}`); };
    for (const name of new Set([...Object.keys(expected.endpoints), ...Object.keys(result.endpoints)])) { const out = []; diff(expected.endpoints[name], result.endpoints[name], name, out); summary.push({ endpoint: name, differences: out.length > 200 ? '>200' : out.length }); if (out.length) lines.push(`## ${name}`, ...out, ''); }
    console.table(summary.filter(s => s.differences !== 0));
    console.log(`${summary.filter(s => s.differences === 0).length}/${summary.length} endpoints identical`);
    if (opt.diff) { fs.mkdirSync(path.dirname(path.resolve(opt.diff)), { recursive: true }); fs.writeFileSync(path.resolve(opt.diff), lines.join('\n')); console.log('details:', path.resolve(opt.diff)); }
  }
  if (opt.out) { fs.mkdirSync(path.dirname(path.resolve(opt.out)), { recursive: true }); fs.writeFileSync(path.resolve(opt.out), JSON.stringify(result, null, 1)); console.log('written:', path.resolve(opt.out), Object.keys(result.endpoints).length, 'endpoints'); }
} finally {
  await new Promise(resolve => server.close(resolve));
  await server.writerShutdown;
  try { db.close(); } catch {}
  await new Promise(resolve => setTimeout(resolve, 300));
  if (!opt.keep) removeScratch(dir); else console.log('scratch kept:', dir);
}
