import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { openDatabase } from '../backend/db.js';
import { createServer } from '../backend/server.js';
import { createV1 } from '../backend/routes/v1.js';
import { tempDirectory, legacyDatabase } from './fixtures.js';
import { createWriter } from '../backend/services/writer-client.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function capture(binding, sessionId) {
  return { schemaVersion: 3, ...binding, sessionId, messageId: randomUUID(), captureId: randomUUID(), kind: 'city', partIndex: 0, partCount: 1, gameDate: '2037-04-01', gameTime: '08:00:00', frameStart: 100, frameEnd: 100, collectedAtUtc: new Date().toISOString(), objects: [], relations: [], metrics: [{ metricKey: 'population', value: 123, rawValue: 123, unit: 'citizens', semantic: 'point', period: 'current', availability: 'available', evidenceId: randomUUID(), observedAt: { frame: 100 } }], quality: {} };
}

test('file-backed v6 uses a query-only HTTP connection and a real single writer', async t => {
  const folder = tempDirectory('phase4-writer'), filename = path.join(folder, 'writer.db');
  const originalKey = process.env.OPENAI_API_KEY; process.env.OPENAI_API_KEY = 'isolated-test-placeholder';
  const db = openDatabase(filename), server = createServer({ db, writerOptions: { fetchStub: true } });
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await server.writerShutdown; db.close(); if (originalKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = originalKey; });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = async (resource, body, method = body ? 'POST' : 'GET') => { const response = await fetch(origin + resource, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); return { response, body: await response.json() }; };
  const post = (resource, body) => request(resource, body, 'POST');
  assert.equal(db.prepare('PRAGMA query_only').get().query_only, 1);
  assert.throws(() => db.prepare("INSERT INTO app_settings VALUES('forbidden','{}')").run(), /readonly|read-only|query_only/i);
  const writerPragmas = await server.v1.writer.call('writer.inspect');
  assert.deepEqual(writerPragmas, { journalMode: 'wal', synchronous: 1, foreignKeys: 1, busyTimeout: 5000, journalSizeLimit: 67108864, queryOnly: 0 });
  const sessionId = randomUUID(), hello = await post('/api/v1/collector/hello', { sessionId, cityName: '阶段4', supportedSchemas: [3], worldLoaded: true });
  assert.equal(hello.response.status, 200);
  const payload = capture(hello.body, sessionId);
  assert.equal((await post('/api/v1/collector/heartbeat', { sessionId, worldLoaded: true, frameIndex: 100 })).response.status, 200);
  assert.equal((await post('/api/v1/collector/captures', payload)).response.status, 202);
  assert.equal(db.prepare('SELECT value FROM metric_values').get().value, 123);
  assert.equal((await fetch(origin + '/api/v1/status').then(response => response.json())).data.writer.online, true);
  const subjectId = `${sessionId}:1:1`, directory = { ...capture(hello.body, sessionId), captureId: randomUUID(), messageId: randomUUID(), kind: 'entity_directory', metrics: [], frameStart: 110, frameEnd: 110, objects: [{ subjectId, entityRef: { sessionId, index: 1, version: 1 }, kind: 'citizen', name: { displayName: '写入路由对象', nameSource: 'custom' }, observedFrame: 110, relationsComplete: true, data: { householdId: 'home-1' } }] };
  assert.equal((await post('/api/v1/collector/captures', directory)).response.status, 202);
  const base = `/api/v1/cities/${hello.body.cityKey}/timelines/${hello.body.timelineId}`;
  const chirp = { ...capture(hello.body, sessionId), captureId: randomUUID(), messageId: randomUUID(), kind: 'events', metrics: [], frameStart: 110, frameEnd: 120, events: [{ sourceEventId: 'phase4-chirp', sourceKind: 'game_chirp', senderId: subjectId, createdFrame: 110, detectedFrame: 120, rawText: '今晚的城市很安静', textStatus: 'resolved' }] };
  assert.equal((await post('/api/v1/collector/captures', chirp)).response.status, 202);
  const contentDeadline = Date.now() + 5000;
  while (!db.prepare('SELECT 1 FROM posts WHERE source_id=?').get('phase4-chirp') && Date.now() < contentDeadline) await sleep(50);
  assert.equal(db.prepare('SELECT body FROM posts WHERE source_id=?').get('phase4-chirp')?.body, '今晚的城市很安静');
  assert.equal((await request('/api/v1/settings', { collector: { enabled: false } }, 'PUT')).response.status, 200);
  assert.equal(JSON.parse(db.prepare("SELECT value_json FROM app_settings WHERE key='config'").get().value_json).collector.enabled, false);
  assert.equal((await request('/api/v1/settings', { collector: { enabled: true } }, 'PUT')).response.status, 200);
  assert.equal((await request('/api/v1/settings', { ai: { enabled: true, model: 'phase4-stub', maxAttempts: 1, timeoutMs: 2000 } }, 'PUT')).response.status, 200);
  assert.equal((await request(`${base}/watchlist/${encodeURIComponent(subjectId)}`, { enabled: true }, 'PUT')).response.status, 200);
  assert.equal(db.prepare('SELECT enabled FROM watchlist WHERE subject_id=?').get(subjectId).enabled, 1);
  const queued = await post(`${base}/subjects/${encodeURIComponent(subjectId)}/refresh`, {});
  assert.equal(queued.response.status, 202);
  const ack = await post(`/api/v1/collector/requests/${queued.body.data.requestId}/ack`, { sessionId, status: 'complete', responseCaptureId: directory.captureId });
  assert.equal(ack.response.status, 200);
  const city2 = await post('/api/v1/collector/hello', { sessionId: randomUUID(), cityName: '关联城市', supportedSchemas: [3] });
  const association = await post('/api/v1/identity/associations', { kind: 'city', fromId: hello.body.cityKey, toId: city2.body.cityKey, evidence: 'isolated phase 4 fixture' });
  assert.equal(association.response.status, 201);
  const job = await server.v1.writer.call('ai.enqueue', { type: 'post', contextId: randomUUID(), version: 1, input: { timelineId: hello.body.timelineId, gameDate: '2037-04-01', facts: [] } });
  assert.ok(db.prepare('SELECT 1 FROM ai_jobs WHERE id=?').get(job.id));
  const aiDeadline = Date.now() + 5000;
  let aiStatus = job.status;
  while (aiStatus === 'pending' && Date.now() < aiDeadline) { await sleep(50); aiStatus = db.prepare('SELECT status FROM ai_jobs WHERE id=?').get(job.id)?.status; }
  assert.equal(aiStatus, 'success', 'AI fetch must use the local worker stub, never the network');
  const secondRequest = await post(`${base}/subjects/${encodeURIComponent(subjectId)}/refresh`, {});
  assert.equal(secondRequest.response.status, 202);
  await server.v1.writer.call('expireRequests', { at: '2099-01-01T00:00:00.000Z' });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM read_requests WHERE status='expired'").get().n, 1);
  const postRow = db.prepare("SELECT * FROM posts WHERE source_id='phase4-chirp'").get();
  assert.equal((await post(`${base}/posts/${postRow.id}/regenerate`, {})).response.status, 202);
  assert.equal(db.prepare('SELECT MAX(version) v FROM posts WHERE source_id=?').get('phase4-chirp').v, 2);
  assert.equal((await post(`${base}/reports/2037-04-01/retry`, {})).response.status, 202);
  const legacy = date => ({ city: { saveId: 'phase4-legacy', name: '旧MVP兼容' }, gameDate: date, collectedAtUtc: `${date}T08:00:00Z`, frameIndex: 100, metrics: { population: 100 } });
  assert.equal((await post('/api/snapshots', legacy('2037-03-01'))).response.status, 201);
  assert.equal((await post('/api/snapshots', legacy('2037-03-02'))).response.status, 201);
  assert.equal((await post('/api/cities/phase4-legacy/reports/2037-03-01/retry', {})).response.status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM snapshots').get().n, 2);
  const pending = server.v1.writer.call('analytics.forecast', { timelineId: hello.body.timelineId, target: 'population', horizon: 3 });
  const rejected = assert.rejects(pending, { status: 503, code: 'writer_unavailable' });
  const faultAt = performance.now();
  await server.v1.writer.terminate();
  await rejected;
  await sleep(100);
  const failed = await post('/api/v1/collector/heartbeat', { sessionId, worldLoaded: true, frameIndex: 101 });
  assert.equal(failed.response.status, 503);
  const down = await fetch(origin + '/api/v1/status').then(response => response.json());
  assert.equal(down.data.writer.online, false);
  assert.match(down.data.writer.lastError, /writer worker exited/);
  const deadline = Date.now() + 5000;
  while (!server.v1.writer.status().online && Date.now() < deadline) await sleep(50);
  assert.equal(server.v1.writer.status().online, true);
  assert.ok(server.v1.writer.status().restarts >= 1);
  t.diagnostic(JSON.stringify({ faultInjectedHttp503: 1, pendingRejected: true, recoveryMs: +(performance.now() - faultAt).toFixed(2), writer: server.v1.writer.status() }));
  assert.equal((await post('/api/v1/collector/heartbeat', { sessionId, worldLoaded: true, frameIndex: 102 })).response.status, 200);
  assert.equal((await post('/api/v1/collector/hello', { sessionId, supportedSchemas: [3], worldLoaded: true })).body.timelineId, hello.body.timelineId);
  const recovered = capture(hello.body, sessionId);
  assert.equal((await post('/api/v1/collector/captures', recovered)).response.status, 202);
});

test('memory compatibility keeps synchronous hello and ingest fixtures', () => {
  const db = openDatabase(':memory:');
  const app = createV1(db), sessionId = randomUUID();
  try {
    const binding = app.identity.hello({ sessionId, cityName: '内存兼容', supportedSchemas: [3], worldLoaded: true });
    assert.equal(typeof binding.then, 'undefined');
    const result = app.ingestion.ingest(capture(binding, sessionId));
    assert.equal(typeof result.then, 'undefined');
    assert.equal(result.captureStatus, 'complete');
  } finally { app.stop(); db.close(); }
});

test('stop during file writer startup rejects readiness and pending calls without restarting', async () => {
  const db = openDatabase(path.join(tempDirectory('writer-startup-stop'), 'fixture.db'));
  const writer = createWriter({ db });
  try {
    const pending = writer.call('hello', { sessionId: randomUUID(), supportedSchemas: [3] });
    const rejected = assert.rejects(pending, { status: 503 });
    await writer.stop(); await rejected;
    await assert.rejects(writer.call('heartbeat', {}), { status: 503 });
    assert.deepEqual(writer.status(), { online: false, lastError: null, restarts: 0 });
    await writer.stop();
  } finally { await writer.stop(); db.close(); }
});

test('file worker shutdown aborts AI fetch, ends open SSE and settles pending RPCs', async t => {
  const original = process.env.OPENAI_API_KEY; process.env.OPENAI_API_KEY = 'isolated-test-placeholder';
  const db = openDatabase(path.join(tempDirectory('writer-ai-abort'), 'fixture.db'));
  const server = createServer({ db, writerOptions: { fetchStub: 'pending' } });
  t.after(async () => { await server.v1.stop(); db.close(); if (original === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = original; });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const stream = await fetch(`${origin}/api/v1/stream`), reader = stream.body.getReader();
  await reader.read();
  await server.v1.writer.call('settings.update', { settings: { ai: { enabled: true, model: 'abort-stub', timeoutMs: 45000 } } });
  const job = await server.v1.writer.call('ai.enqueue', { type: 'post', contextId: randomUUID(), version: 1, input: { facts: [] } });
  const tick = server.v1.writer.call('ai.tick');
  const rejection = assert.rejects(tick, { status: 503 });
  const deadline = Date.now() + 2000;
  while (db.prepare('SELECT status FROM ai_jobs WHERE id=?').get(job.id)?.status !== 'running' && Date.now() < deadline) await sleep(10);
  assert.equal(db.prepare('SELECT status FROM ai_jobs WHERE id=?').get(job.id).status, 'running');
  const started = performance.now();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  await rejection;
  const shutdownMs = performance.now() - started;
  assert.ok(shutdownMs < 2000, 'normal shutdown must abort fetch instead of reaching the 5-second termination fallback');
  t.diagnostic(JSON.stringify({ abortedWorkerAiShutdownMs: +shutdownMs.toFixed(2), pendingRejected: true, restarts: server.v1.writer.status().restarts }));
  while (!(await reader.read()).done) {}
  assert.equal(server.v1.writer.status().restarts, 0);
});

test('file writer emits final SSE notifications, invalidates read caches and handles mixed concurrent writes', async t => {
  const db = openDatabase(path.join(tempDirectory('writer-concurrency'), 'fixture.db')), server = createServer({ db });
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`, controller = new AbortController(), observed = [];
  const stream = await fetch(`${origin}/api/v1/stream`, { signal: controller.signal });
  const streamTask = (async () => { let buffer = ''; for await (const chunk of stream.body) { buffer += new TextDecoder().decode(chunk); let at; while ((at = buffer.indexOf('\n\n')) >= 0) { const event = buffer.slice(0, at); buffer = buffer.slice(at + 2); if (!event.startsWith('event: update')) continue; const value = JSON.parse(event.split('\ndata: ')[1]); observed.push(...(value.type === 'batch' ? value.events : [value])); } } })().catch(error => { if (!controller.signal.aborted) throw error; });
  t.after(async () => { controller.abort(); await streamTask; });
  const sessionId = randomUUID(), binding = await server.v1.identity.hello({ sessionId, supportedSchemas: [3], worldLoaded: true });
  const base = `${origin}/api/v1/cities/${binding.cityKey}/timelines/${binding.timelineId}`;
  const land = () => fetch(`${base}/land-values`).then(response => response.json());
  assert.equal((await land()).items.length, 0);
  const subjectId = `${sessionId}:1:1`, eventCapture = { ...capture(binding, sessionId), kind: 'events', events: [{ sourceEventId: 'concurrent-chirp', sourceKind: 'game_chirp', senderId: subjectId, createdFrame: 100, detectedFrame: 100, rawText: '城市消息', textStatus: 'resolved' }], metrics: [], objects: [] };
  const directory = { ...capture(binding, sessionId), kind: 'entity_directory', metrics: [], objects: [{ subjectId, entityRef: { sessionId, index: 1, version: 1 }, kind: 'citizen', name: { displayName: '市民', nameSource: 'custom' }, observedFrame: 100, data: {} }, { subjectId: `${sessionId}:2:1`, entityRef: { sessionId, index: 2, version: 1 }, kind: 'building', name: { displayName: '建筑', nameSource: 'custom' }, observedFrame: 100, data: { rent: 100, landValue: 20 } }] };
  await server.v1.ingestion.ingest(directory);
  assert.equal((await land()).items[0].rentMean, 100);
  const updated = structuredClone(directory); updated.captureId = randomUUID(); updated.messageId = randomUUID(); updated.frameStart = 200; updated.frameEnd = 200; for (const object of updated.objects) object.observedFrame = 200; updated.objects[1].data.rent = 200;
  const concurrent = await Promise.all([
    server.v1.ingestion.ingest(updated), server.v1.ingestion.ingest(eventCapture),
    ...Array.from({ length: 8 }, (_, i) => server.v1.identity.heartbeat({ sessionId, worldLoaded: true, frameIndex: 201 + i })),
    server.v1.writer.call('watchlist.set', { cityKey: binding.cityKey, target: subjectId, enabled: true }),
    server.v1.writer.call('settings.update', { settings: { collector: { enabled: false }, content: { relatedCitizenPoolSize: 10000 } } }),
    server.v1.writer.call('analytics.forecast', { timelineId: binding.timelineId, target: 'population', horizon: 3 }),
  ]);
  assert.equal(concurrent.length, 13);
  assert.equal(server.v1.settings().collector.enabled, false, 'settings event precedes successful RPC completion');
  assert.equal(server.v1.settings().content.relatedCitizenPoolSize, 500);
  assert.equal((await land()).items[0].rentMean, 200, 'external writer commit invalidates memoized read');
  const settingsWrites = await Promise.all([
    fetch(`${origin}/api/v1/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ collector: { enabled: true } }) }),
    fetch(`${origin}/api/v1/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: { maxEnhancedPostsPerGameDay: 17 } }) }),
  ]);
  for (const response of settingsWrites) { assert.equal(response.status, 200); await response.json(); }
  assert.equal(server.v1.settings().collector.enabled, true);
  assert.equal(server.v1.settings().content.maxEnhancedPostsPerGameDay, 17, 'writer merges concurrent settings patches against the latest persisted state');
  await server.v1.writer.call('derived.drain');
  const refresh = await server.v1.writer.call('refresh', { cityKey: binding.cityKey, target: subjectId, scopes: ['profile'] });
  await server.v1.writer.call('ackRequest', { id: refresh.requestId, sessionId, status: 'complete', responseCaptureId: updated.captureId });
  const job = await server.v1.writer.call('ai.enqueue', { type: 'post', contextId: randomUUID(), version: 1, input: { facts: [] } });
  const end = Date.now() + 3000;
  while ((!observed.some(event => event.type === 'read_request' && event.status === 'complete') || !observed.some(event => event.type === 'job' && event.jobId === job.id)) && Date.now() < end) await sleep(25);
  for (const type of ['capture', 'content', 'forecast', 'read_request', 'job', 'settings']) assert.ok(observed.some(event => event.type === type), `missing final ${type} notification`);
  assert.equal(observed.filter(event => event.type === 'read_request' && event.requestId === refresh.requestId).at(-1).status, 'complete');
  controller.abort(); await streamTask;
});

test('v5 files are refused during read-only preflight before creating a writer', () => {
  const file = path.join(tempDirectory('writer-legacy-refusal'), 'legacy.db'), db = legacyDatabase(file);
  db.close();
  assert.throws(() => openDatabase(file, { readOnly: true }), /schema 5.*archive-database/);
});

test('restart reconstructs committed dirty dates and unprocessed source chirps', async t => {
  const db = openDatabase(path.join(tempDirectory('writer-dirty-recovery'), 'fixture.db')), app = createV1(db);
  t.after(async () => { await app.stop(); db.close(); });
  const sessionId = randomUUID(), binding = await app.identity.hello({ sessionId, supportedSchemas: [3], worldLoaded: true });
  await app.writer.call('derived.pause');
  await app.ingestion.ingest(capture(binding, sessionId));
  await app.ingestion.ingest({ ...capture(binding, sessionId), kind: 'events', metrics: [], events: [{ sourceEventId: 'restart-backlog', sourceKind: 'game_chirp', createdFrame: 100, detectedFrame: 100, rawText: '重启后继续处理', textStatus: 'resolved' }] });
  const eventSession = randomUUID(), eventBinding = await app.identity.hello({ sessionId: eventSession, supportedSchemas: [3], worldLoaded: true });
  await app.ingestion.ingest({ ...capture(eventBinding, eventSession), kind: 'events', metrics: [], events: [{ sourceEventId: 'event-only-backlog', sourceKind: 'game_chirp', createdFrame: 100, detectedFrame: 100, rawText: '仅有微谈的时间线', textStatus: 'resolved' }] });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n, 0);
  await app.writer.terminate();
  const deadline = Date.now() + 5000;
  while (!app.writer.status().online && Date.now() < deadline) await sleep(25);
  assert.equal(app.writer.status().online, true);
  await app.writer.call('derived.drain');
  assert.equal(db.prepare('SELECT body FROM posts WHERE source_id=?').get('restart-backlog').body, '重启后继续处理');
  assert.equal(db.prepare('SELECT body FROM posts WHERE source_id=?').get('event-only-backlog').body, '仅有微谈的时间线');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM reports').get().n, 1);
  for (const [index, date] of ['2037-04-02', '2037-04-03', '2037-04-04'].entries()) {
    const later = capture(binding, sessionId); later.gameDate = date; later.frameStart = later.frameEnd = 300 + index * 100; later.metrics[0].observedAt.frame = later.frameEnd;
    await app.ingestion.ingest(later);
  }
  await app.writer.call('derived.drain');
  const late = capture(binding, sessionId); late.frameStart = late.frameEnd = 200; late.metrics[0].observedAt.frame = 200; late.metrics[0].value = late.metrics[0].rawValue = 999;
  await app.ingestion.ingest(late); await app.writer.call('derived.drain');
  const oldest = db.prepare('SELECT metrics_json FROM daily_aggregates WHERE timeline_id=? AND game_date=? ORDER BY version DESC LIMIT 1').get(binding.timelineId, '2037-04-01');
  assert.equal(JSON.parse(oldest.metrics_json).population.value, 999, 'late captures mark their exact date dirty even beyond the latest two dates');
});
