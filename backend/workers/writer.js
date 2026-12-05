import { parentPort, workerData } from 'node:worker_threads';
import { openDatabase, closeDatabase } from '../db.js';
import { loadConfig, validateSettings } from '../config.js';
import { createIdentity } from '../services/identity.js';
import { createIngestion } from '../services/ingestion.js';
import { createContent } from '../services/posts.js';
import { createAnalytics } from '../services/analytics.js';
import { createAiQueue } from '../ai/queue.js';
import { createService } from '../service.js';
import { completeDays, completedCapture, refreshBinding } from '../store/metadata.js';
import { requestedEntities } from '../store/metadata.js';
import { subjectRecord } from '../store/read.js';
import { id, now, parse, fail, transaction } from '../services/common.js';
import { archiveCapturePayloads } from '../services/capture-retention.js';
import { runtimeRetentionCandidates } from '../store/runtime.js';

function errorData(error) {
  return { message: error?.message || String(error), status: error?.status, code: error?.code, details: error?.details };
}

/**
 * The complete write-side runtime.  It is deliberately also exported for the
 * :memory: compatibility path: tests can use the old synchronous fixtures
 * without pretending that an in-memory SQLite database is shareable between
 * worker threads.
 */
export function createWriterRuntime(db, emit = () => {}, { fetchImpl = fetch, yieldUnits = false } = {}) {
  let settings = validateSettings(parse(db.prepare("SELECT value_json FROM app_settings WHERE key='config'").get()?.value_json, {}), loadConfig());
  const getSettings = () => settings;
  const identity = createIdentity(db, getSettings);
  let content;
  const ai = createAiQueue(db, getSettings, (job, output, status) => {
    content.apply(job, output, status);
  }, fetchImpl, emit);
  content = createContent(db, getSettings, ai.enqueue, emit);
  const analytics = createAnalytics(db, getSettings, ai.enqueue, emit);
  const legacy = createService(db, { aiOptions: { fetchImpl } });
  const dirtyDays = new Set();
  const dirtyContent = new Set();
  let scheduled = false;
  let derivedPaused = false;
  let stopped = false;
  let stopPromise;

  const onCapture = event => {
    emit(event);
    if (event.kind === 'city') {
      dirtyDays.add(`${event.timelineId}\0${event.gameDate}`);
      for (const row of completeDays(db, event.timelineId)) dirtyDays.add(`${event.timelineId}\0${row.game_date}`);
    }
    if (event.kind === 'events' || event.kind === 'city') dirtyContent.add(event.timelineId);
    scheduleDerived();
  };
  // Recreate ingestion with the callback above (the callback is part of the
  // write transaction's completion path, so capture events cannot be lost).
  const ingestion = createIngestion(db, identity, onCapture);

  function scheduleDerived() {
    if (scheduled || stopped || derivedPaused) return;
    scheduled = true;
    setImmediate(runDerived);
  }
  function runDerived() {
    scheduled = false;
    if (stopped || derivedPaused) return;
    const day = dirtyDays.values().next().value;
    if (day !== undefined) {
      dirtyDays.delete(day);
      const [timelineId, date] = day.split('\0');
      try { analytics.summarize(timelineId, date); emit({ type: 'report', timelineId, gameDate: date }); }
      catch (error) { emit({ type: 'writer_error', operation: 'summarize', error: errorData(error) }); }
      scheduleDerived();
      return;
    }
    const timelineId = dirtyContent.values().next().value;
    if (timelineId !== undefined) {
      let worked = false;
      try { worked = content.processOne(timelineId); }
      catch (error) { emit({ type: 'writer_error', operation: 'content', error: errorData(error) }); }
      if (!worked) dirtyContent.delete(timelineId);
      if (worked) dirtyContent.add(timelineId);
      scheduleDerived();
    }
  }

  const archiveTimer = setInterval(() => {
    if (stopped) return;
    try { archiveCapturePayloads(db, { limit: 128 }); }
    catch (error) { emit({ type: 'writer_error', operation: 'archive', error: errorData(error) }); }
  }, 60_000);
  archiveTimer.unref?.();
  const optimizeTimer = setInterval(() => { if (!stopped) { try { db.exec('PRAGMA optimize'); } catch {} } }, 6 * 60 * 60 * 1000);
  optimizeTimer.unref?.();

  function updateSettings(value) {
    settings = validateSettings(value, settings);
    db.prepare("INSERT INTO app_settings VALUES('config',?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json").run(JSON.stringify(settings));
    emit({ type: 'settings', settings });
    return settings;
  }
  function createRefresh({ cityKey, target, scopes }) {
    const binding = refreshBinding(db, target);
    if (!binding || subjectRecord(db, target)?.city_key !== cityKey) fail('关注对象不存在', 404);
    if (!binding.world_loaded || Date.now() - Date.parse(binding.last_heartbeat) > settings.status.heartbeatStaleSeconds * 1000) return { status: 'unavailable', reason: '对象所属游戏会话离线，保留最后观测' };
    const active = db.prepare("SELECT * FROM read_requests WHERE subject_id=? AND status IN ('queued','running') AND expires_at>? ").get(target, now());
    if (active) return { ...active, requestId: active.id };
    const count = db.prepare("SELECT COUNT(*) n FROM read_requests WHERE session_id=? AND status IN ('queued','running') AND expires_at>? ").get(binding.session_id, now()).n;
    if (count >= settings.collector.maxPendingReadRequests) fail('刷新队列已满', 429);
    const requestId = id();
    db.prepare('INSERT INTO read_requests VALUES(?,?,?,?,?,?,?,?,?)').run(requestId, binding.session_id, target, JSON.stringify(scopes), 'queued', new Date(Date.now() + 120000).toISOString(), null, null, now());
    emit({ type: 'read_request', requestId, status: 'queued' });
    return { requestId, status: 'queued' };
  }
  function ackRequest({ id: requestId, sessionId, status, responseCaptureId, error }) {
    const request = db.prepare('SELECT * FROM read_requests WHERE id=? AND session_id=?').get(requestId, sessionId);
    if (!request) fail('未知刷新请求', 404);
    if (!['running', 'complete', 'unavailable', 'expired'].includes(status)) fail('无效请求状态');
    if (status === 'complete' && !completedCapture(db, responseCaptureId, sessionId)) fail('响应批次尚未完整入库', 409);
    db.prepare('UPDATE read_requests SET status=?,response_capture_id=?,error=? WHERE id=?').run(status, responseCaptureId || null, error || null, request.id);
    emit({ type: 'read_request', requestId: request.id, status });
    return { accepted: true };
  }
  function setWatch({ cityKey, target, enabled }) {
    if (subjectRecord(db, target)?.city_key !== cityKey) fail('关注对象不存在', 404);
    db.prepare('INSERT INTO watchlist VALUES(?,?,?,?) ON CONFLICT(city_key,subject_id) DO UPDATE SET enabled=excluded.enabled').run(cityKey, target, enabled ? 1 : 0, now());
    emit({ type: 'watchlist', cityKey, subjectId: target, enabled: Boolean(enabled) });
    return { subjectId: target, enabled: Boolean(enabled) };
  }
  function stop() {
    if (stopPromise) return stopPromise;
    stopped = true;
    clearInterval(archiveTimer); clearInterval(optimizeTimer);
    stopPromise = Promise.all([ai.stop(), analytics.stop(), legacy.stop()]).finally(() => {
      try { db.exec('PRAGMA optimize'); } catch {}
    });
    return stopPromise;
  }
  function status() { return { online: !stopped, aiConfigured: ai.configured() }; }
  async function processContentBatch(timelineId) {
    let posts = 0;
    while (posts < 30) {
      await new Promise(resolve => setImmediate(resolve));
      if (stopped || !content.processOne(timelineId)) break;
      posts++;
    }
    if (!posts && !stopped) emit({ type: 'content', timelineId });
    return { accepted: true, posts };
  }
  function call(method, args = {}) {
    if (stopped) throw Object.assign(new Error('Server stopping'), { status: 503, code: 'writer_unavailable' });
    switch (method) {
      case 'hello': return identity.hello(args);
      case 'heartbeat': return identity.heartbeat(args);
      case 'associate': return identity.associate(args);
      case 'ingest': return ingestion.ingest(args);
      case 'captureStatus': return ingestion.status(args.captureId, args.sessionId);
      case 'expireRequests': {
        const expired = db.prepare("SELECT id FROM read_requests WHERE expires_at<? AND status IN ('queued','running')").all(args.at || now());
        if (expired.length) db.prepare("UPDATE read_requests SET status='expired' WHERE expires_at<? AND status IN ('queued','running')").run(args.at || now());
        for (const request of expired) emit({ type: 'read_request', requestId: request.id, status: 'expired' });
        return { accepted: true };
      }
      case 'ackRequest': return ackRequest(args);
      case 'refresh': return createRefresh(args);
      case 'settings.update': return updateSettings(args.settings);
      case 'watchlist.set': return setWatch(args);
      case 'ai.enqueue': return ai.enqueue(args.type, args.contextId, args.version, args.input);
      case 'ai.tick': return ai.tick();
      case 'content.processTimeline': {
        if (yieldUnits) return processContentBatch(args.timelineId);
        content.processTimeline(args.timelineId); return { accepted: true };
      }
      case 'content.createPost': return content.createPost(...args.args);
      case 'content.comments': return content.comments(args.post);
      case 'content.apply': return content.apply(...args.args);
      case 'content.regenerate': {
        const post = db.prepare('SELECT * FROM posts WHERE id=? AND timeline_id=?').get(args.postId, args.timelineId);
        if (!post) fail('帖子不存在', 404);
        const version = db.prepare('SELECT MAX(version) v FROM posts WHERE source_id=? AND timeline_id=?').get(post.source_id, args.timelineId).v + 1;
        const next = transaction(db, () => {
          const created = content.createPost(parse(post.data_json).source, post.source_kind, args.timelineId, post.game_date, version);
          content.comments(created); return created;
        });
        emit({ type: 'content', timelineId: args.timelineId }); return next;
      }
      case 'ai.retry': return ai.retry(args.jobId);
      case 'derived.pause': derivedPaused = true; return { paused: true };
      case 'derived.resume': derivedPaused = false; scheduleDerived(); return { paused: false };
      case 'derived.drain': return new Promise(resolve => {
        const check = () => {
          if (stopped || derivedPaused || (!scheduled && dirtyDays.size === 0 && dirtyContent.size === 0)) resolve({ drained: true, paused: derivedPaused });
          else setImmediate(check);
        };
        check();
      });
      case 'analytics.summarize': return analytics.summarize(args.timelineId, args.date);
      case 'analytics.forecast': return analytics.runForecast(args.timelineId, args.target, args.horizon, args.asOf);
      case 'legacy.ingest': return legacy.ingest(args.payload);
      case 'legacy.retry': return legacy.retry(args.saveId, args.date);
      case 'archive.raw': return archiveCapturePayloads(db, args.options || {});
      case 'runtime.retention': return runtimeRetentionCandidates(db, { days: settings.storage.runtimeRetentionDays, ...args });
      case 'writer.status': return status();
      case 'writer.inspect': return {
        journalMode: db.prepare('PRAGMA journal_mode').get().journal_mode,
        synchronous: db.prepare('PRAGMA synchronous').get().synchronous,
        foreignKeys: db.prepare('PRAGMA foreign_keys').get().foreign_keys,
        busyTimeout: db.prepare('PRAGMA busy_timeout').get().timeout,
        journalSizeLimit: db.prepare('PRAGMA journal_size_limit').get().journal_size_limit,
        queryOnly: db.prepare('PRAGMA query_only').get().query_only,
      };
      default: throw Object.assign(new Error(`未知 writer 方法: ${method}`), { status: 500, code: 'unknown_writer_method' });
    }
  }
  // Recover committed capture work after an abrupt worker exit. These sets are
  // hints; idempotent summarize/processOne decide whether anything needs writing.
  for (const row of db.prepare('SELECT DISTINCT t.timeline_key,c.game_date FROM captures c JOIN timelines t ON t.id=c.timeline WHERE c.complete=1 AND c.kind=\'city\'').all()) dirtyDays.add(`${row.timeline_key}\0${row.game_date}`);
  for (const row of db.prepare('SELECT DISTINCT t.timeline_key FROM captures c JOIN timelines t ON t.id=c.timeline WHERE c.complete=1 UNION SELECT timeline_id timeline_key FROM source_chirps').all()) {
    dirtyContent.add(row.timeline_key);
  }
  scheduleDerived();
  return { call, stop, status, requestedEntities: sessionId => requestedEntities(db, sessionId) };
}

if (parentPort) {
  const db = openDatabase(workerData.filename, { writer: true });
  const fetchImpl = workerData.fetchStub === 'pending' ? (_url, { signal }) => new Promise((resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }) : workerData.fetchStub ? async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ body: '城市数据已更新', mentions: [], claims: [], hypotheses: [] }) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200 }) : fetch;
  const runtime = createWriterRuntime(db, event => parentPort.postMessage({ type: 'event', event }), { fetchImpl, yieldUnits: true });
  parentPort.postMessage({ type: 'ready' });
  let closing = false;
  parentPort.on('message', async message => {
    if (message.type === 'shutdown') {
      if (closing) return;
      closing = true;
      await runtime.stop();
      try { closeDatabase(db); } catch {}
      parentPort.postMessage({ type: 'shutdown_complete' });
      parentPort.close();
      return;
    }
    if (message.type !== 'call' || closing) return;
    try {
      const result = await runtime.call(message.method, message.args);
      parentPort.postMessage({ type: 'result', requestId: message.requestId, result });
    } catch (error) {
      parentPort.postMessage({ type: 'error', requestId: message.requestId, error: errorData(error) });
    }
  });
  parentPort.on('close', () => { runtime.stop(); try { closeDatabase(db); } catch {} });
}
