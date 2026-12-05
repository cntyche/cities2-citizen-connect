// These events invalidate current state. Keep the latest capture per kind/day
// and the latest state of each request/job, without merging different event types.
function eventKey(event) {
  if (event.type === 'capture') return JSON.stringify([event.type, event.timelineId, event.kind, event.gameDate]);
  if (event.type === 'content') return JSON.stringify([event.type, event.timelineId]);
  if (event.type === 'read_request') return JSON.stringify([event.type, event.requestId]);
  if (event.type === 'job') return JSON.stringify([event.type, event.jobId]);
  return Symbol();
}

export function subscribeUpdates(req, res, events, ready, onClose = () => {}) {
  const pending = new Map();
  let closed = false, timer = null, lastSent = performance.now();
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer); clearInterval(heartbeat); pending.clear();
    events.off('update', listener);
    req.off('close', close); res.off('close', close); res.off('error', close);
    onClose(close);
    if (!res.destroyed && !res.writableEnded) res.end();
  };
  const write = text => {
    if (closed) return false;
    if (res.destroyed || res.writableEnded || res.writableLength > 65536) { close(); return false; }
    res.write(text); return true;
  };
  const schedule = () => {
    timer = setTimeout(flush, Math.max(1, Math.ceil(1000 - (performance.now() - lastSent))));
    timer.unref();
  };
  const flush = () => {
    timer = null;
    if (closed || !pending.size) return;
    // Timers may fire early; use a monotonic clock to enforce the full interval.
    if (performance.now() - lastSent < 1000) { schedule(); return; }
    const batch = [...pending.values()]; pending.clear();
    const update = batch.length === 1 ? batch[0] : { type: 'batch', events: batch };
    if (write(`event: update\ndata: ${JSON.stringify(update)}\n\n`)) lastSent = performance.now();
  };
  const listener = event => {
    const key = eventKey(event);
    pending.delete(key); pending.set(key, event);
    if (!timer) schedule();
  };
  const heartbeat = setInterval(() => write(': heartbeat\n\n'), 15000); heartbeat.unref();
  req.once('close', close); res.once('close', close); res.once('error', close);
  events.on('update', listener);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  write(`event: ready\ndata: ${JSON.stringify(ready)}\n\n`);
  return close;
}
