import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { openDatabase } from '../backend/db.js';
import { createV1 } from '../backend/routes/v1.js';
import { createServer } from '../backend/server.js';
import { validateEnvelope } from '../backend/services/contracts.js';
import { buildContext, subjectAt, commenterContext } from '../backend/services/context.js';
import { selectCommenters } from '../backend/services/comment-selection.js';
import { validateContent } from '../backend/ai/validate.js';
import { aggregateMetric } from '../backend/services/analytics.js';
import { forecast } from '../backend/forecasts/models.js';

function setup(t) { const db = openDatabase(':memory:'), app = createV1(db); t.after(() => { app.stop(); db.close(); }); const session = randomUUID(), binding = app.identity.hello({ sessionId: session, cityName: '测试城市', supportedSchemas: [3], worldLoaded: true }); return { db, app, binding, session }; }
function envelope(f, overrides = {}) { return { schemaVersion: 3, messageId: randomUUID(), captureId: randomUUID(), ...f.binding, kind: 'city', partIndex: 0, partCount: 1, gameDate: '2037-01-01', gameTime: '08:00:00', frameStart: 100, frameEnd: 100, collectedAtUtc: new Date().toISOString(), objects: [], relations: [], metrics: [{ metricKey: 'population', parameter: '', value: 100, rawValue: 100, unit: 'citizens', period: 'current', semantic: 'point', availability: 'available', evidenceId: randomUUID(), observedAt: { frame: 100 } }], quality: { availability: 'available' }, ...overrides }; }
function object(f, n, kind = 'citizen', data = {}, frame = 100, name = '市民' + n) { return { subjectId: `${f.session}:${n}:1`, entityRef: { sessionId: f.session, index: n, version: 1 }, kind, name: { displayName: name, nameSource: 'custom' }, observedFrame: frame, relationsComplete: true, data }; }
function entities(f, objects, frame = 100, overrides = {}) { const p = envelope(f, { kind: 'entity_directory', objects, metrics: [], frameStart: frame, frameEnd: frame, ...overrides }); f.app.ingestion.ingest(p); return p; }

test('v3 accepts precise integer strings and distinguishes missing from zero', t => {
  const f = setup(t), p = envelope(f); p.metrics[0].value = null; p.metrics[0].rawValue = '9223372036854775807'; f.app.ingestion.ingest(p);
  assert.equal(f.db.prepare('SELECT raw FROM metric_values').get().raw, '9223372036854775807');
  const invalid = envelope(f); invalid.metrics[0].value = 9223372036854775807; assert.throws(() => validateEnvelope(invalid), /大整数/);
  const empty = envelope(f, { metrics: [] }); assert.throws(() => validateEnvelope(empty), /空载荷/);
  const zero = envelope(f); zero.metrics[0].value = 0; f.app.ingestion.ingest(zero); assert.equal(f.db.prepare('SELECT value FROM metric_values ORDER BY capture DESC,series DESC').get().value, 0);
});

test('multipart batches remain invisible until complete, retries are idempotent and conflicts roll back', t => {
  const f = setup(t), first = envelope(f, { partCount: 2 });
  const second = { ...envelope(f), captureId: first.captureId, partIndex: 1, partCount: 2, metrics: [{ ...first.metrics[0], metricKey: 'money', evidenceId: randomUUID() }] };
  assert.equal(f.app.ingestion.ingest(first).captureStatus, 'staging'); assert.equal(f.db.prepare('SELECT COUNT(*) n FROM metric_values').get().n, 0);
  assert.equal(f.app.ingestion.ingest(first).duplicate, true);
  assert.throws(() => f.app.ingestion.ingest({ ...first, gameTime: '09:00:00' }), /重复消息/);
  assert.equal(f.app.ingestion.ingest(second).captureStatus, 'complete'); assert.equal(f.db.prepare('SELECT COUNT(*) n FROM metric_values').get().n, 2);
});

test('sessions reconnect, same names stay separate and reloads fork verified saves', t => {
  const f = setup(t), again = f.app.identity.hello({ sessionId: f.session, cityName: '改名城市', supportedSchemas: [3] }); assert.equal(again.cityKey, f.binding.cityKey);
  const other = f.app.identity.hello({ sessionId: randomUUID(), cityName: '改名城市', supportedSchemas: [3] }); assert.notEqual(other.cityKey, again.cityKey);
  const saveIdentity = { value: 'save-id', source: 'verified-test' };
  const a = f.app.identity.hello({ sessionId: randomUUID(), cityName: 'A', supportedSchemas: [3], saveIdentity });
  const b = f.app.identity.hello({ sessionId: randomUUID(), cityName: 'B', supportedSchemas: [3], saveIdentity }); assert.equal(a.cityKey, b.cityKey); assert.notEqual(a.timelineId, b.timelineId);
  assert.throws(() => f.app.ingestion.ingest(envelope(f, { timelineId: b.timelineId })), /不匹配/);
});

test('rename preserves past names, same-name subjects differ, relations expire and references stay session scoped', t => {
  const f = setup(t), a = object(f, 1), home = object(f, 2, 'building', {}, 100, '旧大厦'), b = object(f, 3, 'building', {}, 100, '旧大厦');
  entities(f, [a, home, b], 100, { relations: [{ fromSubjectId: a.subjectId, toSubjectId: home.subjectId, relationType: 'lives_at' }] });
  entities(f, [{ ...a, observedFrame: 200 }, { ...home, observedFrame: 200, name: { displayName: '新大厦', nameSource: 'custom' } }], 200);
  assert.equal(subjectAt(f.db, home.subjectId, 150).nameAtCapture, '旧大厦'); assert.equal(subjectAt(f.db, home.subjectId).nameAtCapture, '新大厦'); assert.equal(subjectAt(f.db, b.subjectId).nameAtCapture, '旧大厦');
  assert.equal(subjectAt(f.db, a.subjectId, 150).relations.length, 1); assert.equal(subjectAt(f.db, a.subjectId, 250).relations.length, 0);
});

test('context never uses future city or author facts and commenter input excludes another household finances', t => {
  const f = setup(t), author = object(f, 1, 'citizen', { income: 999, health: 33 }), commenter = object(f, 2, 'citizen', { health: 80 });
  f.app.ingestion.ingest(envelope(f)); entities(f, [author, commenter]);
  entities(f, [{ ...author, observedFrame: 300, data: { income: 555, health: 1 } }], 300);
  const context = buildContext(f.db, { timelineId: f.binding.timelineId, sourceEventId: 'event', senderId: author.subjectId, frame: 200, rawText: '今天走走' });
  assert.equal(context.facts.find(fact => fact.field === 'author').value.health, 33);
  const post = { id: 'post', timeline_id: f.binding.timelineId, context_id: context.id, source_id: 'event', body: '今天走走' };
  const view = commenterContext(f.db, post, subjectAt(f.db, commenter.subjectId), 200); assert.ok(!JSON.stringify(view.facts).includes('999')); assert.ok(JSON.stringify(view.facts).includes('80'));
  const early = buildContext(f.db, { timelineId: f.binding.timelineId, sourceEventId: 'early', senderId: author.subjectId, frame: 50 }); assert.equal(early.facts.length, 0);
});

test('real commenter selection is reproducible, excludes author and deduplicates households', t => {
  const f = setup(t), objects = Array.from({ length: 10 }, (_, i) => object(f, i + 1, 'citizen', { householdId: `family${Math.floor(i / 2)}`, homeDistrictId: 'd1', ageGroup: 'Adult', educationLevel: 2 })); entities(f, objects);
  const post = { id: 'post', author_id: objects[0].subjectId, timeline_id: f.binding.timelineId, game_date: '2037-01-01', frame: 100 };
  const a = selectCommenters(f.db, post, f.app.settings()), b = selectCommenters(f.db, post, f.app.settings()); assert.deepEqual(a.chosen.map(c => c.id), b.chosen.map(c => c.id)); assert.ok(a.chosen.length >= 3 && a.chosen.length <= 5); assert.ok(a.chosen.every(c => c.id !== post.author_id)); assert.equal(new Set(a.chosen.map(c => c.snapshot.data.householdId)).size, a.chosen.length);
});

test('chirps produce immutable evidence and stable comments even with AI unavailable', t => {
  const f = setup(t); f.app.ingestion.ingest(envelope(f)); entities(f, Array.from({ length: 8 }, (_, i) => object(f, i + 1, 'citizen', { householdId: `h${i}` })));
  const event = envelope(f, { kind: 'events', metrics: [], frameStart: 110, frameEnd: 110, events: [{ sourceEventId: 'chirp-1', sourceKind: 'game_chirp', senderId: `${f.session}:1:1`, createdFrame: 100, detectedFrame: 110, rawText: '城市的一天', textStatus: 'resolved' }] });
  f.app.ingestion.ingest(event); f.app.content.processTimeline(f.binding.timelineId); f.app.content.processTimeline(f.binding.timelineId);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM posts').get().n, 1); assert.ok(f.db.prepare('SELECT COUNT(*) n FROM comments').get().n >= 3); assert.equal(f.db.prepare('SELECT body FROM posts').get().body, '城市的一天');
});

test('AI rejects fabricated numbers, entities, evidence and unsupported events', () => {
  const input = { facts: [{ evidenceId: 'e1', subjectId: 's1', nameAtCapture: '甲', field: 'population', value: 100, availability: 'available' }] };
  const output = { body: '人口 100', mentions: [{ subjectId: 's1', nameAtCapture: '甲' }], claims: [{ text: '人口 100', type: 'observed', evidenceIds: ['e1'] }], hypotheses: [] };
  assert.equal(validateContent(output, input), output);
  assert.throws(() => validateContent({ ...output, body: '人口 999' }, input), /数字/); assert.throws(() => validateContent({ ...output, mentions: [{ subjectId: 's2' }] }, input), /对象/); assert.throws(() => validateContent({ ...output, body: '电梯坏了' }, input), /具体事件/);
});

test('daily semantics do not sum repeated windows, cumulative reset is segmented and missing is not zero', () => {
  const sample = (value, frame, semantic, sampleKey = frame) => ({ value, observed_frame: frame, semantic, availability: value == null ? 'missing' : 'available', data_json: JSON.stringify({ sampleKey }), evidence_id: String(frame), period: 'window', unit: 'raw' });
  assert.equal(aggregateMetric([sample(100, 1, 'daily', 1), sample(100, 2, 'daily', 1)]).value, 100);
  assert.equal(aggregateMetric([sample(10, 1, 'cumulative'), sample(20, 2, 'cumulative'), sample(3, 3, 'cumulative')]).value, 13);
  assert.equal(aggregateMetric([sample(null, 1, 'point'), sample(30, 2, 'point')]).value, 30);
});

test('daily reports persist versions and close prior days without creating news or events', t => {
  const f = setup(t), first = envelope(f); f.app.ingestion.ingest(first);
  f.app.analytics.summarize(f.binding.timelineId, first.gameDate);
  const original = f.db.prepare('SELECT * FROM reports').get(); assert.ok(original.body.includes('常住人口'));
  const next = envelope(f, { gameDate: '2037-01-02', frameStart: 200, frameEnd: 200 }); next.metrics[0].observedAt.frame = 200; next.metrics[0].value = 130;
  f.app.ingestion.ingest(next); f.app.analytics.summarize(f.binding.timelineId, first.gameDate); f.app.analytics.summarize(f.binding.timelineId, next.gameDate);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM reports WHERE game_date=?').get(first.gameDate).n, 2);
  const closed = JSON.parse(f.db.prepare('SELECT quality_json FROM daily_aggregates WHERE game_date=? ORDER BY version DESC LIMIT 1').get(first.gameDate).quality_json); assert.equal(closed.closed, true);
  f.app.content.processTimeline(f.binding.timelineId); assert.equal(f.db.prepare("SELECT COUNT(*) n FROM sqlite_schema WHERE name='news_articles'").get().n,0);
  const fire = envelope(f, { kind: 'events', metrics: [], events: [{ sourceEventId: 'fire-1', sourceKind: 'game_event', eventType: 'fire', detectedFrame: 100, state: 'active' }] });
  f.app.ingestion.ingest(fire); f.app.content.processTimeline(f.binding.timelineId);
  f.app.ingestion.ingest({ ...fire, messageId: randomUUID(), captureId: randomUUID(), events: [{ ...fire.events[0], detectedFrame: 200, state: 'ended' }] }); f.app.content.processTimeline(f.binding.timelineId);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM sqlite_schema WHERE name='news_articles'").get().n,0);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM sqlite_schema WHERE name='city_events'").get().n,0);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM ai_jobs WHERE type='news'").get().n,0);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM captures WHERE kind='events'").get().n,0);
});

test('rankings use complete batch only and fixed property rent index excludes composition changes', t => {
  const f = setup(t); const a = object(f, 1, 'building', { rent: 10 }), b = object(f, 2, 'building', { rent: 30 });
  entities(f, [a, b], 100, { kind: 'building', quality: { domain: 'building', scanComplete: true, total: 2 } });
  entities(f, [{ ...a, observedFrame: 200, data: { rent: 20 } }, { ...b, observedFrame: 200, data: { rent: 60 } }, object(f, 3, 'building', { rent: 1000 }, 200)], 200, { kind: 'building', gameDate: '2037-01-02', quality: { domain: 'building', scanComplete: true, total: 3 } });
  const land = f.app.analytics.landValues(f.binding.timelineId); assert.equal(land.items[1].fixedRentIndex, 200); assert.equal(land.quality.fixedSampleCount, 2);
  const board = f.app.analytics.ranking(f.binding.timelineId, 'building-rent'); assert.equal(board.quality.scope, 'complete_scan'); assert.equal(board.items[0].value, 1000);
});

test('forecasts enforce valid-day threshold, compare horizon-specific rolling errors and withhold unsupported intervals', () => {
  const series = Array.from({ length: 40 }, (_, i) => ({ day: new Date(Date.UTC(2037, 0, i + 1)).toISOString().slice(0, 10), value: 100 + i }));
  assert.equal(forecast(series.slice(0, 6)).status, 'accumulating'); const short = forecast(series.slice(0, 8)); assert.equal(short.model, 'flat'); assert.equal(short.points[0].lower, null);
  const full = forecast(series); assert.ok(full.scores[full.model] <= full.scores.flat); assert.ok(full.points[0].lower !== null);
  assert.equal(forecast([...series.slice(0, 6), series[9]]).status, 'accumulating');
});

test('HTTP integration covers collector, profiles, refresh ack, settings, gzip limits and SPA paths', async t => {
  const db = openDatabase(':memory:'), server = createServer({ db }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = async (path, body, method = body ? 'POST' : 'GET') => { const response = await fetch(origin + path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: response.status, body: await response.json() }; };
  const session = randomUUID(); const hello = await request('/api/v1/collector/hello', { sessionId: session, cityName: '接口城', supportedSchemas: [3], worldLoaded: true }); assert.equal(hello.status, 200);
  const f = { session, binding: hello.body }, citizen = object(f, 1); const env = envelope(f, { kind: 'citizen_context', metrics: [], objects: [citizen] }); assert.equal((await request('/api/v1/collector/captures', env)).status, 202);
  const prefix = `/api/v1/cities/${f.binding.cityKey}/timelines/${f.binding.timelineId}`;
  assert.equal((await request(`${prefix}/citizens/${citizen.subjectId}`)).body.data.nameAtCapture, '市民1');
  const refresh = await request(`${prefix}/subjects/${citizen.subjectId}/refresh`, {}); assert.equal(refresh.status, 202); assert.equal(refresh.body.data.status, 'queued');
  const pending = await request(`/api/v1/collector/requests?sessionId=${session}`); assert.equal(pending.body.items.length, 1);
  assert.equal((await request(`/api/v1/collector/requests/${refresh.body.data.requestId}/ack`, { sessionId: session, status: 'complete', responseCaptureId: env.captureId })).status, 200);
  assert.equal((await request(`${prefix}/watchlist/${citizen.subjectId}`, { enabled: true }, 'PUT')).status, 200);
  assert.equal((await request(`${prefix}/watchlist`)).body.items.length, 1);
  for (const path of ['overview', 'feed', 'reports', 'news', 'map/layers', 'land-values', 'rankings/citizen-health', 'forecasts', 'search?q=市民']) assert.equal((await request(`${prefix}/${path}`)).status, 200, path);
  assert.equal((await request('/api/v1/runtime/metrics')).status, 200);
  assert.equal((await fetch(origin + '/citizens/test')).status, 200);
  const oversized = await fetch(origin + '/api/v1/collector/captures', { method: 'POST', headers: { 'content-encoding': 'gzip' }, body: gzipSync('x'.repeat(1048577)) }); assert.equal(oversized.status, 413);
});
