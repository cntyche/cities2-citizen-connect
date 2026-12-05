import http from 'node:http';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { openDatabase } from './db.js';
import { createService } from './service.js';
import { createV1 } from './routes/v1.js';
import { createGunzip } from 'node:zlib';
import { loadAiEnvironment } from './ai/environment.js';
import path from 'node:path';

export function createServer({ db, service, writerOptions } = {}) {
  let ownsReadConnection = false;
  if (!db) {
    // Bootstrap/migrate before exposing the read-only HTTP handle.  The
    // bootstrap connection is closed before the dedicated writer starts.
    const bootstrap = openDatabase();
    const filename = bootstrap.prepare('PRAGMA database_list').get()?.file;
    bootstrap.close();
    db = openDatabase(filename || path.join(process.cwd(), 'data', 'skyline.db'), { readOnly: true });
    ownsReadConnection = true;
  }
  const databaseFile = db.prepare('PRAGMA database_list').get()?.file;
  if (databaseFile) {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA query_only=ON;');
    // Even callers using the factory with an already-open file connection get
    // an actual SQLite read-only handle in the HTTP server.
    if (!ownsReadConnection) { db = openDatabase(databaseFile, { readOnly: true }); ownsReadConnection = true; }
  }
  service ||= createService(db);
  const v1 = createV1(db, { readOnlyConnection: Boolean(databaseFile), writerOptions });
  const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); };
  const publicDir = path.join(process.cwd(), 'backend', 'public');
  const sendStatic = (res, pathname) => {
    const relative = pathname === '/' ? 'index.html' : pathname.slice(1);
    const file = path.resolve(publicDir, relative);
    if (!file.startsWith(path.resolve(publicDir) + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return false;
    const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml' };
    res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file)); return true;
  };
  const readBody = (req) => new Promise((resolve, reject) => {
    const encoding = req.headers['content-encoding'];
    if (encoding && encoding !== 'gzip' && encoding !== 'identity') return reject(Object.assign(new Error('unsupported content encoding'), { status: 415 }));
    const stream = encoding === 'gzip' ? req.pipe(createGunzip()) : req;
    let bytes = 0, exceeded = false; const chunks = [];
    stream.on('data', chunk => { bytes += chunk.length; if (bytes > v1.settings().server.maxBodyBytes) { if (!exceeded) reject(Object.assign(new Error('request too large'), { status: 413 })); exceeded = true; } else if (!exceeded) chunks.push(chunk); });
    stream.on('end', () => { if (exceeded) return; try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(Object.assign(new Error('invalid JSON'), { status: 400 })); } });
    stream.on('error', error => reject(Object.assign(error, { status: 400 }))); req.on('error', reject);
  });
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (await v1.route(req, res, url, readBody, json)) return;
      if (req.method === 'GET' && url.pathname === '/api/health') return json(res, 200, { ok: true, service: 'skyline-daily-reporter' });
      if (req.method === 'GET' && url.pathname === '/api/dashboard/status' || req.method === 'GET' && url.pathname === '/api/status') {
        const city = db.prepare('SELECT * FROM city_saves ORDER BY last_seen_at DESC LIMIT 1').get();
        const snapshot = city && db.prepare('SELECT * FROM snapshots WHERE city_id=? ORDER BY collected_at_utc DESC, id DESC LIMIT 1').get(city.id);
        return json(res, 200, { connected: v1.status().collectorOnline, ...v1.status(), lastSeenAt: snapshot?.collected_at_utc ?? null, snapshot: snapshot && { ...snapshot, city: { name: city.city_name, saveId: city.save_id }, gameDate: snapshot.game_date, gameTime: snapshot.game_time, selectedSpeed: snapshot.selected_speed, paused: Boolean(snapshot.paused), metrics: { population: snapshot.population, money: snapshot.money, income: snapshot.income, expense: snapshot.expense, workerCount: snapshot.worker_count, unemployed: snapshot.unemployed }, economy: snapshot.economy_json ? JSON.parse(snapshot.economy_json) : null } });
      }
      if (req.method === 'GET' && (url.pathname === '/api/dashboard/cities' || url.pathname === '/api/cities')) return json(res, 200, { cities: db.prepare('SELECT save_id AS saveId, city_name AS name FROM city_saves ORDER BY last_seen_at DESC').all() });
      if (req.method === 'GET' && (url.pathname === '/api/dashboard/history' || url.pathname === '/api/history')) {
        const saveId = url.searchParams.get('saveId'); const city = saveId ? service.getCity.get(saveId) : db.prepare('SELECT * FROM city_saves ORDER BY last_seen_at DESC LIMIT 1').get();
        const points = city ? db.prepare('SELECT game_date AS date, AVG(population) AS population, AVG(money) AS money, NULL AS unemployment FROM snapshots WHERE city_id=? GROUP BY game_date ORDER BY game_date').all(city.id) : [];
        return json(res, 200, { points });
      }
      if (req.method === 'GET' && (url.pathname === '/api/dashboard/reports' || url.pathname === '/api/reports')) {
        const saveId = url.searchParams.get('saveId'); const city = saveId ? service.getCity.get(saveId) : db.prepare('SELECT * FROM city_saves ORDER BY last_seen_at DESC LIMIT 1').get();
        const reports = city ? db.prepare('SELECT game_date AS gameDate, stats_json, ai_status AS aiStatus, ai_markdown AS aiMarkdown, error FROM daily_reports WHERE city_id=? ORDER BY game_date DESC').all(city.id).map(r => ({ ...r, stats: JSON.parse(r.stats_json) })) : [];
        return json(res, 200, { reports });
      }
       if (req.method === 'POST' && url.pathname === '/api/snapshots') return json(res, 201, await v1.writer.call('legacy.ingest', { payload: await readBody(req) }));
      if (req.method === 'GET' && url.pathname === '/api/cities') return json(res, 200, db.prepare('SELECT * FROM city_saves ORDER BY last_seen_at DESC').all());
      const cityMatch = url.pathname.match(/^\/api\/cities\/([^/]+)$/);
      if (req.method === 'GET' && cityMatch) { const city = service.getCity.get(decodeURIComponent(cityMatch[1])); return city ? json(res, 200, city) : json(res, 404, { error: 'city not found' }); }
      const snapMatch = url.pathname.match(/^\/api\/cities\/([^/]+)\/snapshots$/);
      if (req.method === 'GET' && snapMatch) {
        const city = service.getCity.get(decodeURIComponent(snapMatch[1]));
        if (!city) return json(res, 404, { error: 'city not found' });
        const date = url.searchParams.get('date');
        return json(res, 200, date ? service.getSamples.all(city.id, date) : db.prepare('SELECT * FROM snapshots WHERE city_id=? ORDER BY collected_at_utc, id').all(city.id));
      }
      const districtMatch = url.pathname.match(/^\/api\/cities\/([^/]+)\/districts$/);
      if (req.method === 'GET' && districtMatch) {
        const city = service.getCity.get(decodeURIComponent(districtMatch[1]));
        if (!city) return json(res, 404, { error: 'city not found' });
        const date = url.searchParams.get('date');
        const rows = date
          ? db.prepare('SELECT district_name AS name, rent, properties, game_date AS gameDate, collected_at_utc AS collectedAtUtc FROM district_rents WHERE city_id=? AND game_date=? ORDER BY collected_at_utc DESC, rent DESC').all(city.id, date)
          : db.prepare('SELECT district_name AS name, rent, properties, game_date AS gameDate, collected_at_utc AS collectedAtUtc FROM district_rents WHERE city_id=? AND collected_at_utc=(SELECT MAX(collected_at_utc) FROM district_rents WHERE city_id=?) ORDER BY rent DESC').all(city.id, city.id);
        return json(res, 200, { districts: rows });
      }
      const reports = url.pathname.match(/^\/api\/cities\/([^/]+)\/reports$/);
      if (req.method === 'GET' && reports) { const city = service.getCity.get(decodeURIComponent(reports[1])); return city ? json(res, 200, db.prepare('SELECT * FROM daily_reports WHERE city_id=? ORDER BY game_date DESC').all(city.id)) : json(res, 404, { error: 'city not found' }); }
      const retry = url.pathname.match(/^\/api\/cities\/([^/]+)\/reports\/([^/]+)\/retry$/);
       if (req.method === 'POST' && retry) { const report = await v1.writer.call('legacy.retry', { saveId: decodeURIComponent(retry[1]), date: decodeURIComponent(retry[2]) }); return report ? json(res, 200, report) : json(res, 404, { error: 'report not found' }); }
      if (req.method === 'GET' && !url.pathname.startsWith('/api/') && sendStatic(res, url.pathname)) return;
      if (req.method === 'GET' && !url.pathname.startsWith('/api/') && !path.extname(url.pathname) && sendStatic(res, '/')) return;
      json(res, 404, { error: 'not found' });
    } catch (error) { if (!res.headersSent) json(res, error.status || (['invalid JSON', 'city.saveId, gameDate and collectedAtUtc are required', 'invalid gameDate format', 'invalid collectedAtUtc'].includes(error.message) ? 400 : 500), req.url.startsWith('/api/v1/') ? { error: { code: error.code || 'request_failed', message: error.message, details: error.details } } : { error: error.message }); }
  });
  server.writerShutdown = Promise.resolve();
  let stopping = false;
  const stop = () => {
    if (!stopping) { stopping = true; server.writerShutdown = Promise.resolve(v1.stop()).finally(() => { if (ownsReadConnection) { try { db.close(); } catch {} } }); }
    return server.writerShutdown;
  };
  const close = server.close.bind(server);
  server.close = callback => { stop(); return close(error => { void server.writerShutdown.then(() => callback?.(error), failure => callback?.(failure)); }); };
  server.on('close', stop);
  server.v1 = v1;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  loadAiEnvironment();
  const server = createServer(); const port = Number(process.env.PORT || 3210);
  const host = server.v1.settings().server.host;
  server.listen(port, host, () => console.log(`市民通 listening on http://${host}:${port}`));
}
