import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { openDatabase } from '../backend/db.js';
import { createServer } from '../backend/server.js';
import { validateSettings } from '../backend/config.js';
import { runtimeQuantiles, summarizeRuntime } from '../backend/services/runtime-metrics.js';
import { runtimeReport } from '../tools/bench/runtime-report.mjs';
import { recordRuntime } from '../backend/store/runtime.js';
import { tempDirectory } from './fixtures.js';

test('collector switch defaults to true and accepts only booleans', () => {
  assert.equal(validateSettings().collector.enabled, true);
  assert.equal(validateSettings({ collector: { enabled: false } }).collector.enabled, false);
  for (const value of [0, 1, 'false', null, {}, []]) assert.throws(() => validateSettings({ collector: { enabled: value } }), /collector.enabled/);
  assert.equal(validateSettings({}, validateSettings({ collector: { enabled: false } })).collector.enabled, false);
});

test('runtime percentiles weight new windows by frames and ignore zero-frame windows', () => {
  const samples = [
    { frames: 100, frameMsP50: 10, frameMsP95: 20, frameMsP99: 30, frameMsMax: 40, frameMsMean: 15 },
    { frames: 1, frameMsP50: 100, frameMsP95: 200, frameMsP99: 300, frameMsMax: 400, frameMsMean: 150 },
    { frames: 0, frameMsP50: 9999, frameMsP95: 9999, frameMsP99: 9999, frameMsMax: 9999, frameMsMean: 9999 }
  ];
  const q = runtimeQuantiles(samples, 'frameMs');
  assert.equal(q.p50, 10); assert.equal(q.p95, 20); assert.equal(q.p99, 30); assert.equal(q.max, 400);
  assert.equal(q.mean, 1650 / 101); assert.match(q.method, /estimate/);
  assert.equal(runtimeQuantiles([{ frames: 0, readMsP50: 0 }], 'readMs'), null);
});

test('runtime aggregation retains legacy raw read samples and exposes domain throughput', () => {
  const legacy = runtimeQuantiles([{ readSamplesMs: [1, 2, 9] }, { readMs: 3 }], 'readMs');
  assert.equal(legacy.p50, 2); assert.equal(legacy.p95, 3); assert.equal(legacy.max, 9); assert.equal(legacy.mean, 3.75);
  const summary = summarizeRuntime([
    { frames: 100, windowSeconds: 5, simulationFrames: 1000, dropped: 2, rejected: 1, frameMsMean: 50, domains: { household_sample: { slices: 50, entities: 200, ms: 10 } } },
    { frames: 100, windowSeconds: 5, simulationFrames: 500, dropped: 1, rejected: 2, frameMsMean: 50, domains: { household_sample: { slices: 50, entities: 100, ms: 15 } } }
  ]);
  assert.equal(summary.domains.household_sample.entitiesPerSecond, 30); assert.equal(summary.simFramesPerSecond, 150);
  assert.equal(summary.frameCoverage, 1); assert.equal(summary.dropped, 3); assert.equal(summary.rejected, 3);
});

async function fixture(t) {
  const db = openDatabase(':memory:'), server = createServer({ db });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = async (url, body, method = body === undefined ? 'GET' : 'POST', gzip = false) => {
    const response = await fetch(origin + url, { method, headers: { 'content-type': 'application/json', ...(gzip ? { 'content-encoding': 'gzip' } : {}) }, body: body === undefined ? undefined : gzip ? gzipSync(JSON.stringify(body)) : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const sessionId = randomUUID();
  const hello = await request('/api/v1/collector/hello', { sessionId, supportedSchemas: [3], modVersion: '0.4.1', worldLoaded: true }, 'POST', true);
  assert.equal(hello.status, 200);
  return { db, server, request, origin, sessionId, binding: hello.body };
}
function envelope(f) {
  return { schemaVersion: 3, modVersion: '0.4.1', messageId: randomUUID(), captureId: randomUUID(), sessionId: f.sessionId, cityKey: f.binding.cityKey, timelineId: f.binding.timelineId,
    kind: 'building', partIndex: 0, partCount: 1, gameDate: '2037-01-01', gameTime: '08:00:00', frameStart: 100, frameEnd: 100, collectedAtUtc: '2026-12-05T00:00:00Z',
    objects: [{ subjectId: `${f.sessionId}:1:1`, kind: 'building', entityRef: { sessionId: f.sessionId, index: 1, version: 1 }, name: { displayName: '测试楼', nameSource: 'custom' }, observedFrame: 100, relationsComplete: true, data: {} }], relations: [], metrics: [], events: [], layers: [], quality: {} };
}

test('HTTP switch roundtrip reaches hello/heartbeat, disabled heartbeats remain observable and refresh is unavailable', async t => {
  const f = await fixture(t); assert.equal(f.binding.config.enabled, true);
  const capture = envelope(f); assert.equal((await f.request('/api/v1/collector/captures', capture)).status, 202);
  const refreshUrl = `/api/v1/cities/${f.binding.cityKey}/timelines/${f.binding.timelineId}/subjects/${capture.objects[0].subjectId}/refresh`;
  const queued = await f.request(refreshUrl, {}); assert.equal(queued.body.data.status, 'queued');
  assert.equal((await f.request('/api/v1/settings', { collector: { enabled: 'false' } }, 'PUT')).status, 422);
  assert.equal((await f.request('/api/v1/settings', { collector: { enabled: false } }, 'PUT')).body.data.collector.enabled, false);
  const heartbeat = await f.request('/api/v1/collector/heartbeat', { sessionId: f.sessionId, worldLoaded: true, queueMetrics: { frames: 180, enabled: false, disabledFrames: 180, frameMsP50: 16, frameMsP95: 20, frameMsP99: 30, frameMsMax: 35, frameMsMean: 17, readMsP50: .1, readMsP95: .2, readMsP99: .3, readMsMax: .4 } }, 'POST', true);
  assert.equal(heartbeat.status, 200); assert.equal(heartbeat.body.config.enabled, false);
  assert.equal((await f.request(refreshUrl, {})).body.data.status, 'unavailable');
  assert.equal((await f.request(`/api/v1/collector/requests/${queued.body.data.requestId}/ack`, { sessionId: f.sessionId, status: 'unavailable', error: 'collector_disabled' })).status, 200);
  assert.equal(f.db.prepare('SELECT status FROM read_requests WHERE id=?').get(queued.body.data.requestId).status, 'unavailable');
  const metrics = (await f.request('/api/v1/runtime/metrics')).body.data;
  assert.equal(metrics.samples[0].frames, 180); assert.equal(metrics.samples[0].readSamplesMs, undefined); assert.equal(metrics.readMs.p95, .2); assert.equal(metrics.frameMs.p99, 30);
  const unknown = await f.request('/api/v1/collector/heartbeat', { sessionId: randomUUID() }, 'POST', true);
  assert.equal(unknown.status, 409); assert.equal(unknown.body.error.code, 'unknown_session');
  assert.equal((await f.request('/api/v1/settings', { collector: { enabled: true } }, 'PUT')).body.data.collector.enabled, true);
  assert.equal((await f.request(refreshUrl, {})).body.data.status, 'queued');
});

test('gzip v3 capture roundtrip remains idempotent and backend enforces decompressed 1MiB', async t => {
  const f = await fixture(t), capture = envelope(f);
  assert.equal((await f.request('/api/v1/collector/captures', capture, 'POST', true)).status, 202);
  assert.equal((await f.request('/api/v1/collector/captures', capture, 'POST', true)).body.duplicate, true);
  const conflict = structuredClone(capture); conflict.objects[0].data.value = 'changed';
  assert.equal((await f.request('/api/v1/collector/captures', conflict, 'POST', true)).status, 409);
  const large = envelope(f); large.objects[0].data.text = 'x'.repeat(1048576);
  const wire = gzipSync(JSON.stringify(large)); assert.ok(wire.length < 1048576);
  assert.equal((await f.request('/api/v1/collector/captures', large, 'POST', true)).status, 413);
  const bad = await fetch(f.origin + '/api/v1/collector/captures', { method: 'POST', headers: { 'content-encoding': 'gzip' }, body: gzipSync('{invalid') });
  assert.equal(bad.status, 400);
  const encoding = await fetch(f.origin + '/api/v1/collector/captures', { method: 'POST', headers: { 'content-encoding': 'br' }, body: '{}' }); assert.equal(encoding.status, 415);
});

test('runtime report groups session/enabled/phases and lists actual scan start/completion quality', async t => {
  const f = await fixture(t), db = f.db;
  for(const key of ['s1','s2'])f.server.v1.identity.hello({sessionId:key,supportedSchemas:[3]});
  const s1=f.server.v1.identity.session('s1'),s2=f.server.v1.identity.session('s2');
  recordRuntime(db,s1.id,'2026-12-05T00:00:05Z',{frames:100,enabled:false,windowSeconds:5,simulationFrames:50});
  recordRuntime(db,s1.id,'2026-12-05T00:00:10Z',{frames:200,enabled:true,enabledFrames:150,disabledFrames:50,windowSeconds:5,simulationFrames:100});
  recordRuntime(db,s2.id,'2026-12-05T00:00:10Z',{readSamplesMs:[1,2,3]});
  db.prepare('INSERT INTO scans(scan_key,timeline,session,domain,total,processed,complete,frame_start,frame_end,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run('legacy-scan',s1.timeline,s1.id,'building',0,0,1,100,200,'2026-12-05T00:00:10Z');
  const capture = envelope(f);
  capture.quality = { scanId: 'scan', domain: 'building', incremental: true, scanComplete: true, total: 1, processed: 1, scanStartedAtUtc: '2026-12-05T00:00:00Z', scanObservedAtUtc: '2026-12-05T00:00:10Z' };
  f.server.v1.ingestion.ingest(capture);
  const report = runtimeReport(db, ['2026-12-05T00:00:07Z']);
  assert.equal(report.groups.length, 3); assert.equal(report.groups[0].enabled, 'off'); assert.equal(report.groups[1].phase, 1); assert.equal(report.groups[1].mixedWindows, 1);
  assert.equal(report.groups[2].enabled, 'legacy_unknown'); assert.equal(report.scans.find(s => s.id === 'legacy-scan').startedAt, null);
  const scan = report.scans.find(s => s.id === 'scan');
  assert.equal(scan.startedAt, '2026-12-05T00:00:00Z'); assert.equal(scan.completedAt, '2026-12-05T00:00:10Z'); assert.equal(scan.pages, 1);
  assert.throws(() => runtimeReport(db, ['invalid']), /phases/);
});

test('runtime report CLI copies and retains an isolated fixture without opening source for writes', async t => {
  const dir=tempDirectory('runtime-report'),file=path.join(dir,'fixture.db'),db=openDatabase(file),server=createServer({db});
  t.after(async()=>{await server.v1.stop();db.close();});
  await server.v1.identity.hello({sessionId:'fixture-session',supportedSchemas:[3]});
  await server.v1.identity.heartbeat({sessionId:'fixture-session',queueMetrics:{enabled:true,frames:100,windowSeconds:5,simulationFrames:500}});
  await server.v1.stop();
  const child = spawnSync(process.execPath, ['--no-warnings', 'tools/bench/runtime-report.mjs', '--db', file], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  const text = child.stdout.slice(0, child.stdout.indexOf('\nscratch kept:'));
  const report = JSON.parse(text); assert.equal(report.groups[0].frames, 100); assert.equal(report.groups[0].simFramesPerSecond, 100);
  assert.notEqual(report.scratch, dir); assert.ok(fs.existsSync(path.join(report.scratch, 'fixture.db')));
});
