import { Worker } from 'node:worker_threads';
import { id, fail } from './common.js';

// SQLite ingestion, decompression and the complete-batch transaction run off the
// HTTP thread. WAL readers continue to see the previous committed batch.
export function ingestionWorker(db, fallback, notify) {
  const filename = db.prepare('PRAGMA database_list').get()?.file;
  if (!filename) return fallback;
  let worker;
  const pending = new Map();
  function start() {
    if (worker) return worker;
    worker = new Worker(new URL('../workers/ingestion.js', import.meta.url), { workerData: { filename } }); worker.unref();
    worker.on('message', ({ requestId, result, error, events }) => {
      const request = pending.get(requestId); if (!request) return;
      pending.delete(requestId);
      if (error) request.reject(Object.assign(new Error(error.message), error));
      else { for (const event of events || []) notify(event); request.resolve(result); }
    });
    worker.on('error', error => { for (const p of pending.values()) p.reject(error); pending.clear(); worker = null; });
    return worker;
  }
  return { status: fallback.status, ingest(payload) {
    if (pending.size >= 64) fail('入库队列繁忙，请使用相同消息 ID 重试', 503, 'ingestion_busy');
    const requestId = id();
    return new Promise((resolve, reject) => { pending.set(requestId, { resolve, reject }); start().postMessage({ requestId, payload }); });
  }, stop() { if (worker) void worker.terminate(); for (const p of pending.values()) p.reject(new Error('Server stopping')); pending.clear(); } };
}
