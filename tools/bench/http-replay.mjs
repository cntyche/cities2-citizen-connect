// End-to-end replay through the real HTTP server and single writer, the way the Mod
// sends data (one request in flight). Measures request latency, main-thread event-loop
// delay and the latency of a status probe that stands in for the web UI and heartbeats.
// Usage: node tools/bench/http-replay.mjs --corpus artifacts/bench/corpus.ndjson.gz
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { fork } from 'node:child_process';
import { options, scratch, removeScratch, readCorpus, load, quantiles, mib, pageBytes, count } from './lib.mjs';

const opt = options({ corpus: 'artifacts/bench/corpus.ndjson.gz', settle: '3000', probe: '200' });
delete process.env.OPENAI_API_KEY;
const { openDatabase } = await load('backend/db.js');
const { createServer } = await load('backend/server.js');
const errors = { http503: 0, sqliteBusyResponses: 0, sqliteBusyLogs: 0, sqliteBusyWorkerEvents: 0, sqliteBusyRpc: 0, workerErrors: [] };
const isBusy = text => /SQLITE_BUSY|database (?:is )?(?:locked|busy)/i.test(text);
const recordResponse = (res, text) => { if (res.status === 503) errors.http503++; if (isBusy(text)) errors.sqliteBusyResponses++; };
const originalError = console.error;
console.error = (...args) => { if (isBusy(args.map(String).join(' '))) errors.sqliteBusyLogs++; originalError(...args); };
const { header, captures } = readCorpus(opt.corpus), dir = scratch('http'), file = path.join(dir, 'http.db');
let child,childCall,childMeasurement;
if(opt['isolated-client']){
  child=fork(new URL('./http-replay-server.mjs',import.meta.url),[file],{stdio:['ignore','inherit','inherit','ipc']});
  const pending=new Map();let sequence=0;
  childCall=(method,args)=>new Promise((resolve,reject)=>{const id=++sequence;pending.set(id,{resolve,reject});child.send({id,method,args});});
  const ready=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',code=>{for(const request of pending.values())request.reject(new Error(`server child exited ${code}`));pending.clear();reject(new Error(`server child exited ${code}`));});child.on('message',message=>{if(message.ready){resolve(message);return;}const request=pending.get(message.id);if(!request)return;pending.delete(message.id);message.error?request.reject(Object.assign(new Error(message.error.message),message.error)):request.resolve(message.result);});});
  child.port=ready.port;
}
const db = child?null:openDatabase(file), server = child?{v1:{writer:{file:true,call:childCall,status:()=>({online:true,lastError:null,restarts:0})}},on(){},listen(_port,_host,resolve){resolve();},address:()=>({port:child.port})}:createServer({ db });
assert.equal(server.v1.writer.file, true, 'benchmark requires the real file-backed writer');
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/api/v1`;
const clientWork={stringifyMs:0,responseParseMs:0,requests:0};
const post = async (suffix, body) => {
  for (;;) {
    const t = performance.now(),encoded=JSON.stringify(body),stringified=performance.now(),res = await fetch(base + suffix, { method: 'POST', headers: { 'content-type': 'application/json' }, body: encoded });
    const text = await res.text(), ms = performance.now() - t;
    recordResponse(res, text);
    if (res.status === 503) { await new Promise(r => setTimeout(r, 25)); continue; }
    if (!res.ok) throw new Error(`${suffix} HTTP ${res.status}: ${text.slice(0, 200)}`);
    const parseStart=performance.now(),parsed=JSON.parse(text);
    clientWork.stringifyMs+=stringified-t;clientWork.responseParseMs+=performance.now()-parseStart;clientWork.requests++;
    return { ms, body: parsed };
  }
};
const loop = monitorEventLoopDelay({ resolution: 10 }), probes = [];
const streamAbort = new AbortController(), gaps = [], writeGaps = [], expectedCaptures = new Map(), receivedCaptures = new Map();
const sse = { ready: 0, updates: 0, serverWrites: 0, batchedUpdates: 0, events: 0, maxBatchSize: 0, types: {} };
const captureKey = event => JSON.stringify([event.timelineId, event.kind, event.gameDate]);
let streamTask, lastUpdate, contentTask, contentRunning = false;
const content = { requested: Boolean(opt.content), calls: 0, posts: 0, errors: [] };
server.on('request', (req, res) => {
  if (req.url !== '/api/v1/stream') return;
  const write = res.write; let lastWrite;
  res.write = function (chunk, ...args) {
    if (String(chunk).startsWith('event: update')) {
      const time = performance.now(); if (lastWrite != null) writeGaps.push(time - lastWrite); lastWrite = time; sse.serverWrites++;
    }
    return write.call(this, chunk, ...args);
  };
});
let probing = true;
const probe = (async () => { while (probing) { const t = performance.now(); try { const res = await fetch(`${base}/status`); recordResponse(res, await res.text()); } catch {} probes.push(performance.now() - t); await new Promise(r => setTimeout(r, Number(opt.probe))); } })();
try {
  const response = await fetch(`${base}/stream`, { signal: streamAbort.signal });
  if (!response.ok) throw new Error(`stream HTTP ${response.status}`);
  streamTask = (async () => {
    const decoder = new TextDecoder(); let buffer = '';
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let at;
      while ((at = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, at); buffer = buffer.slice(at + 2);
        if (frame.startsWith('event: ready')) sse.ready++;
        if (!frame.startsWith('event: update')) continue;
        const time = performance.now(); if (lastUpdate != null) gaps.push(time - lastUpdate); lastUpdate = time;
        const update = JSON.parse(frame.split('\ndata: ')[1]), batch = update.type === 'batch' ? update.events : [update];
        sse.updates++; if (update.type === 'batch') sse.batchedUpdates++;
        sse.events += batch.length; sse.maxBatchSize = Math.max(sse.maxBatchSize, batch.length);
        for (const event of batch) {
          sse.types[event.type] = (sse.types[event.type] || 0) + 1;
          if (event.type === 'capture') receivedCaptures.set(captureKey(event), event.captureId);
          if (event.type === 'writer_error') { errors.workerErrors.push(event); if (isBusy(JSON.stringify(event))) errors.sqliteBusyWorkerEvents++; }
        }
      }
    }
  })().catch(error => { if (!streamAbort.signal.aborted) sse.error = error.message; });
  const bindings = new Map();
  for (const s of header.sessions) bindings.set(s.sessionKey, (await post('/collector/hello', { sessionId: s.sessionKey, cityName: s.cityName, supportedSchemas: [3], worldLoaded: true, capabilities: s.capabilities || {} })).body);
  const writerPragmas = await server.v1.writer.call('writer.inspect');
  if (opt.content) await server.v1.writer.call('derived.pause');
  if(child)await childCall('measure.start');else loop.enable();
  const per = new Map(), start = performance.now();
  if (opt.content) {
    contentRunning = true;
    contentTask = (async () => {
      while (contentRunning) {
        for (const { timelineId } of bindings.values()) {
          try { const result = await server.v1.writer.call('content.processTimeline', { timelineId }); content.calls++; content.posts += result.posts || 0; }
          catch (error) { content.errors.push(error.message); if (isBusy(error.message)) errors.sqliteBusyRpc++; }
        }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    })();
  }
  for (const c of captures) {
    const b = bindings.get(c.payload.sessionId), r = await post('/collector/captures', { ...c.payload, cityKey: b.cityKey, timelineId: b.timelineId });
    if (!r.body.discarded) expectedCaptures.set(captureKey({ ...c.payload, timelineId: b.timelineId }), c.payload.captureId);
    const key = `${c.kind}/${c.domain ?? '-'}`; (per.get(key) || per.set(key, []).get(key)).push(r.ms);
  }
  const sendMs = performance.now() - start;
  contentRunning = false; await contentTask;
  const drainStart = performance.now();
  if (opt.content) await server.v1.writer.call('derived.resume');
  await server.v1.writer.call('derived.drain');
  const drainMs = performance.now() - drainStart, processingMs = performance.now() - start;
  await new Promise(r => setTimeout(r, Number(opt.settle)));
  if(child)childMeasurement=await childCall('measure.stop');else loop.disable(); probing = false; await probe;
  streamAbort.abort(); await streamTask;
  const read = new DatabaseSync(file, { readOnly: true });
  const result = { captures: captures.length, workerPath: server.v1.writer.file, writer: server.v1.writer.status(), writerPragmas, content, sendSeconds: +(sendMs / 1000).toFixed(3), drainMs: +drainMs.toFixed(2), processingMs: +processingMs.toFixed(2), capturesPerSecond: +(captures.length * 1000 / processingMs).toFixed(2), pendingSourceChirps: read.prepare('SELECT COUNT(*) n FROM source_chirps c WHERE NOT EXISTS(SELECT 1 FROM posts p WHERE p.timeline_id=c.timeline_id AND p.source_id=c.id)').get().n, eventLoopDelayMs: { p50: +(loop.percentile(50) / 1e6).toFixed(1), p99: +(loop.percentile(99) / 1e6).toFixed(1), max: +(loop.max / 1e6).toFixed(1) }, statusProbeMs: quantiles(probes), errors: { ...errors, sqliteBusy: errors.sqliteBusyResponses + errors.sqliteBusyLogs + errors.sqliteBusyWorkerEvents + errors.sqliteBusyRpc }, sse: { ...sse, minObservedGapMs: gaps.length ? +Math.min(...gaps).toFixed(2) : null, minServerWriteGapMs: writeGaps.length ? +Math.min(...writeGaps).toFixed(2) : null, finalCaptureKeys: expectedCaptures.size, finalCapturesReceived: [...expectedCaptures].every(([key, id]) => receivedCaptures.get(key) === id) }, posts: count(read, 'posts'), comments: count(read, 'comments'), dbMiB: mib(pageBytes(read)) };
  result.measurement={mode:child?'isolated-client':'same-process',eventLoopResolutionMs:10,corpusDecodedBeforeMeasurement:true,clientStringifyAndFetchOnServerThread:!child,settleMs:Number(opt.settle)};
  result.clientWork=clientWork;
  if(childMeasurement){result.eventLoopDelayMs=childMeasurement.eventLoopDelayMs;result.sse.serverWrites=childMeasurement.serverWrites;result.sse.minServerWriteGapMs=childMeasurement.minServerWriteGapMs;result.errors.sqliteBusyLogs+=childMeasurement.busyLogs;result.errors.sqliteBusy+=childMeasurement.busyLogs;result.writer=await childCall('bench.writerStatus');}
  console.log(JSON.stringify(result));
  if (opt.out) fs.writeFileSync(opt.out, JSON.stringify(result, null, 2));
  console.table([...per].map(([kind, list]) => ({ kind, ...quantiles(list) })));
  read.close();
} finally {
  contentRunning = false; await contentTask;
  streamAbort.abort(); await streamTask;
  probing = false; await probe;
  if(child){const exited=new Promise(resolve=>child.once('exit',resolve));await childCall('shutdown');await exited;}else{await new Promise(resolve => server.close(resolve));await server.writerShutdown;try { db.close(); } catch {}}
  await new Promise(resolve => setTimeout(resolve, 300));
  console.error = originalError;
  if (!opt.keep) removeScratch(dir); else console.log('scratch kept:', dir);
}
