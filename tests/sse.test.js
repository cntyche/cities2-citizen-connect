import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { openDatabase } from '../backend/db.js';
import { createServer } from '../backend/server.js';
import { subscribeUpdates } from '../backend/services/stream.js';
import { streamEvents } from '../backend/public/js/stream.js';

function streamFixture(t) {
  let clock = 0;
  t.mock.method(performance, 'now', () => clock);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const events = new EventEmitter(), req = new EventEmitter(), res = new EventEmitter(), frames = [];
  res.writableLength = 0;
  res.writeHead = code => { assert.equal(code, 200); };
  res.write = text => { assert.equal(res.writableEnded, undefined); frames.push({ at: clock, text }); };
  res.end = () => { res.writableEnded = true; };
  const close = subscribeUpdates(req, res, events, { backendOnline: true }); t.after(close);
  const tick = ms => { clock += ms; t.mock.timers.tick(ms); };
  const updates = () => frames.filter(frame => frame.text.startsWith('event: update')).map(frame => ({ at: frame.at, events: streamEvents(JSON.parse(frame.text.split('data: ')[1])) }));
  return { req, res, events, frames, tick, updates, close };
}

test('SSE bursts retain event types, timelines, request IDs and final states with one update per second', t => {
  const f = streamFixture(t), emit = event => f.events.emit('update', event);
  const capture = { type: 'capture', timelineId: 't1', kind: 'building', gameDate: '2037-01-01', captureId: 'old' };
  emit(capture); emit({ ...capture, captureId: 'latest' });
  emit({ ...capture, timelineId: 't2', captureId: 'other-timeline' });
  emit({ ...capture, kind: 'city', captureId: 'city' });
  emit({ type: 'content', timelineId: 't1' }); emit({ type: 'content', timelineId: 't1' });
  emit({ type: 'read_request', requestId: 'r1', status: 'running' });
  emit({ type: 'read_request', requestId: 'r2', status: 'unavailable' });
  emit({ type: 'read_request', requestId: 'r1', status: 'complete' });
  emit({ type: 'job', jobId: 'j1', status: 'running' }); emit({ type: 'job', jobId: 'j1', status: 'success' });
  f.tick(999); assert.equal(f.updates().length, 0);
  f.tick(1);
  const first = f.updates()[0]; assert.equal(first.events.length, 7);
  assert.deepEqual(first.events.filter(event => event.type === 'read_request'), [{ type: 'read_request', requestId: 'r2', status: 'unavailable' }, { type: 'read_request', requestId: 'r1', status: 'complete' }]);
  assert.deepEqual(first.events.filter(event => event.type === 'capture').map(event => event.captureId), ['latest', 'other-timeline', 'city']);
  assert.equal(first.events.find(event => event.type === 'job').status, 'success');
  for (let index = 0; index < 10; index++) { emit({ type: 'content', timelineId: 't1', revision: index }); f.tick(100); }
  assert.deepEqual(f.updates().map(update => update.at), [1000, 2000]);
  assert.equal(f.updates()[1].events[0].revision, 9);
  emit({ type: 'read_request', requestId: 'r3', status: 'expired' });
  f.tick(1000); assert.equal(f.updates()[2].events[0].status, 'expired', 'a final update flushes without another event');
  f.tick(1000); assert.equal(f.updates().length, 3);
});

test('SSE ready/heartbeats survive and disconnect removes pending timers and all subscription listeners', t => {
  const f = streamFixture(t);
  assert.match(f.frames[0].text, /^event: ready/);
  f.tick(15000); assert.equal(f.frames.at(-1).text, ': heartbeat\n\n');
  f.events.emit('update', { type: 'content', timelineId: 't1' });
  assert.equal(f.events.listenerCount('update'), 1);
  f.req.emit('close');
  assert.equal(f.events.listenerCount('update'), 0);
  assert.equal(f.req.listenerCount('close'), 0);
  assert.equal(f.res.listenerCount('close'), 0);
  assert.equal(f.res.listenerCount('error'), 0);
  const length = f.frames.length;
  f.tick(60000); f.events.emit('update', { type: 'content', timelineId: 't1' });
  assert.equal(f.frames.length, length);
  f.close();
});

test('SSE rate limits and pending events belong to each client independently', t => {
  const f = streamFixture(t);
  f.events.emit('update', { type: 'content', timelineId: 't1' }); f.tick(500);
  const req = new EventEmitter(), res = new EventEmitter(), frames = [];
  res.writeHead = () => {}; res.write = text => frames.push(text); res.end = () => { res.writableEnded = true; };
  const close = subscribeUpdates(req, res, f.events, {}); t.after(close);
  f.events.emit('update', { type: 'read_request', requestId: 'r1', status: 'complete' });
  f.tick(500);
  assert.equal(f.updates().length, 1); assert.equal(frames.filter(text => text.startsWith('event: update')).length, 0);
  f.req.emit('close'); assert.equal(f.events.listenerCount('update'), 1);
  f.tick(500);
  const update = frames.find(text => text.startsWith('event: update'));
  assert.deepEqual(streamEvents(JSON.parse(update.split('data: ')[1])), [{ type: 'read_request', requestId: 'r1', status: 'complete' }]);
  close(); assert.equal(f.events.listenerCount('update'), 0);
});

test('SSE backpressure and response close release their subscriptions', t => {
  const f = streamFixture(t);
  f.res.writableLength = 65537; f.events.emit('update', { type: 'content', timelineId: 't1' }); f.tick(1000);
  assert.equal(f.res.writableEnded, true); assert.equal(f.events.listenerCount('update'), 0);
  const req = new EventEmitter(), res = new EventEmitter(), events = new EventEmitter();
  res.writeHead = () => {}; res.write = () => {}; res.end = () => { res.writableEnded = true; };
  const close = subscribeUpdates(req, res, events, {}); t.after(close);
  res.emit('close'); assert.equal(events.listenerCount('update'), 0);
});

test('HTTP SSE batches are consumed by the actual client decoder and retain refresh completion', { timeout: 10000 }, async t => {
  const db = openDatabase(':memory:'), server = createServer({ db });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const abort = new AbortController(); let reader;
  t.after(async () => { abort.abort(); if (reader) await reader.cancel().catch(() => {}); server.v1.stop(); await new Promise(resolve => server.close(resolve)); db.close(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body) => { const response = await fetch(origin + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); assert.ok(response.ok); return response.json(); };
  const sessionId = randomUUID(), binding = await post('/api/v1/collector/hello', { sessionId, supportedSchemas: [3], worldLoaded: true });
  const subjectId = `${sessionId}:1:1`, captureId = randomUUID();
  const response = await fetch(origin + '/api/v1/stream', { signal: abort.signal });
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = '';
  const nextFrame = async () => {
    while (!buffer.includes('\n\n')) { const chunk = await reader.read(); assert.equal(chunk.done, false); buffer += decoder.decode(chunk.value, { stream: true }); }
    const at = buffer.indexOf('\n\n'), text = buffer.slice(0, at); buffer = buffer.slice(at + 2); return text;
  };
  assert.match(await nextFrame(), /^event: ready/);
  await post('/api/v1/collector/captures', { schemaVersion: 3, ...binding, sessionId, captureId, messageId: randomUUID(), kind: 'citizen_context', partIndex: 0, partCount: 1, gameDate: '2037-01-01', gameTime: '08:00:00', collectedAtUtc: new Date().toISOString(), frameStart: 100, frameEnd: 100, objects: [{ subjectId, entityRef: { sessionId, index: 1, version: 1 }, kind: 'citizen', name: { displayName: '市民' }, observedFrame: 100, data: {}, relationsComplete: true }], relations: [], metrics: [] });
  const refresh = await post(`/api/v1/cities/${binding.cityKey}/timelines/${binding.timelineId}/subjects/${subjectId}/refresh`, {});
  const requestId = refresh.data.requestId;
  await post(`/api/v1/collector/requests/${requestId}/ack`, { sessionId, status: 'running' });
  server.v1.content.processTimeline(binding.timelineId);
  await post(`/api/v1/collector/requests/${requestId}/ack`, { sessionId, status: 'complete', responseCaptureId: captureId });
  const frame = await nextFrame(); assert.match(frame, /^event: update/);
  const events = streamEvents(JSON.parse(frame.split('\ndata: ')[1]));
  assert.deepEqual(new Set(events.map(event => event.type)), new Set(['capture', 'content', 'read_request']));
  assert.deepEqual(events.find(event => event.type === 'read_request'), { type: 'read_request', requestId, status: 'complete' });
  assert.equal(events.find(event => event.type === 'capture').captureId, captureId);
});
