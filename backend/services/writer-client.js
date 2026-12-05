import { Worker } from 'node:worker_threads';
import { id } from './common.js';
import { createWriterRuntime } from '../workers/writer.js';

const unavailable = (message = '写入线程不可用') => Object.assign(new Error(message), { status: 503, code: 'writer_unavailable' });

export function createWriter({ db, notify = () => {}, fetchStub = false } = {}) {
  const filename = db.prepare('PRAGMA database_list').get()?.file || '';
  // SQLite :memory: databases cannot be shared by worker_threads.  Keep the
  // old synchronous fixture contract, but expose exactly the same call names.
  if (!filename) {
    const runtime = createWriterRuntime(db, notify);
    return {
      call(method, args) { if (!runtime.status().online) throw unavailable('Server stopping'); return runtime.call(method, args); },
      status: () => ({ online: runtime.status().online, lastError: null, restarts: 0 }),
      stop: () => runtime.stop(),
      terminate: () => Promise.reject(new Error('memory writer cannot be terminated independently')),
      get online() { return runtime.status().online; },
      file: false,
    };
  }

  let worker = null, stopped = false, online = false, starting = true;
  let lastError = null, restarts = 0, restartDelay = 1000, restartTimer = null, startedOnce = false;
  let readyResolve, readyReject;
  let shutdownPromise;
  let ready;
  const pending = new Map();

  function rejectPending(error) {
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  }
  function scheduleRestart() {
    if (stopped || restartTimer) return;
    const delay = restartDelay;
    restartDelay = Math.min(30000, restartDelay * 2);
    restartTimer = setTimeout(() => { restartTimer = null; spawn(); }, delay);
    restartTimer.unref?.();
  }
  function failed(current, error) {
    if (worker !== current || stopped) return;
    worker = null;
    lastError = error?.message || String(error);
    online = false; starting = false;
    const failure = Object.assign(unavailable(lastError), { cause: error });
    rejectPending(failure);
    try { readyReject(failure); } catch {}
    scheduleRestart();
  }
  function spawn() {
    if (stopped) return;
    if (startedOnce) restarts++;
    startedOnce = true;
    starting = true;
    ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
    // A restart may fail before any HTTP request is waiting for readiness.
    ready.catch(() => {});
    const current = new Worker(new URL('../workers/writer.js', import.meta.url), { workerData: { filename, fetchStub } });
    current.unref(); worker = current;
    current.on('message', message => {
      if (worker !== current || stopped) return;
      if (message.type === 'ready') {
        online = true; starting = false; lastError = null; restartDelay = 1000; readyResolve(true); return;
      }
      if (message.type === 'event') { notify(message.event); return; }
      const request = pending.get(message.requestId);
      if (!request) return;
      pending.delete(message.requestId);
      if (message.type === 'error') request.reject(Object.assign(new Error(message.error.message), message.error));
      else request.resolve(message.result);
    });
    current.on('error', error => failed(current, error));
    current.on('exit', code => {
      if (worker !== current || stopped) return;
      failed(current, new Error(`writer worker exited (${code})`));
    });
  }
  spawn();

  const call = (method, args = {}) => {
    if (method === 'writer.status') return Promise.resolve(status());
    return (async () => {
      if (stopped || (!online && restarts > 0)) throw unavailable(lastError || 'Server stopping');
      const current = worker;
      if (starting) {
        try { await ready; } catch { throw unavailable(lastError || undefined); }
      }
      if (stopped || !online || !current || worker !== current) throw unavailable(lastError || undefined);
      if (pending.size >= 256) throw Object.assign(unavailable('写入队列繁忙，请稍后重试'), { code: 'writer_busy' });
      const requestId = id();
      return await new Promise((resolve, reject) => {
        pending.set(requestId, { resolve, reject });
        try { current.postMessage({ type: 'call', requestId, method, args }); }
        catch (error) { pending.delete(requestId); reject(error); }
      });
    })();
  };
  function status() { return { online, lastError, restarts }; }
  function stop() {
    if (stopped) return shutdownPromise || Promise.resolve();
    stopped = true; online = false; starting = false;
    if (restartTimer) clearTimeout(restartTimer);
    readyReject(unavailable('Server stopping'));
    rejectPending(unavailable('Server stopping'));
    if (worker) {
      const current = worker; worker = null;
      current.ref();
      shutdownPromise = new Promise(resolve => {
        let completed = false;
        const finish = () => { if (completed) return; completed = true; clearTimeout(forceTimer); resolve(); };
        current.once('exit', finish);
        const forceTimer = setTimeout(() => { void current.terminate().finally(finish); }, 5000);
        try { current.postMessage({ type: 'shutdown' }); }
        catch { void current.terminate().finally(finish); }
      });
      return shutdownPromise;
    }
    return Promise.resolve();
  }
  return { call, status, stop, terminate: () => worker?.terminate(), get online() { return online; }, file: true };
}
