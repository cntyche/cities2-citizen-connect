import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { openDatabase } from '../backend/db.js';
import { createServer } from '../backend/server.js';
import { tempDirectory } from './fixtures.js';

test('file-backed worker atomically publishes facts while preserving the legacy database', async () => {
  const folder = tempDirectory('worker');
  const filename = path.join(folder, `worker-${randomUUID()}.db`), db = openDatabase(filename), server = createServer({ db });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const origin = `http://127.0.0.1:${server.address().port}`;
    const post = async (resource, body) => { const response = await fetch(origin + resource, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); const data = await response.json(); assert.ok(response.ok, JSON.stringify(data)); return data; };
    const sessionId = randomUUID(), binding = await post('/api/v1/collector/hello', { sessionId, cityName: 'worker test', supportedSchemas: [3] });
    const payload = { schemaVersion: 3, ...binding, sessionId, messageId: randomUUID(), captureId: randomUUID(), kind: 'city', partIndex: 0, partCount: 1, gameDate: '2037-01-01', gameTime: '08:00:00', frameStart: 100, frameEnd: 100, collectedAtUtc: new Date().toISOString(), objects: [], relations: [], metrics: [{ metricKey: 'population', value: 123, rawValue: 123, unit: 'citizens', semantic: 'point', period: 'current', availability: 'available', evidenceId: randomUUID(), observedAt: { frame: 100 } }], quality: {} };
    assert.equal((await post('/api/v1/collector/captures', payload)).captureStatus, 'complete');
    assert.equal((await post('/api/v1/collector/captures', payload)).duplicate, true);
    assert.equal(db.prepare('SELECT value FROM metric_values').get().value, 123);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM schema_migrations').get().n, 1);
  } finally { await new Promise(resolve => server.close(resolve)); await server.writerShutdown; db.close(); }
});
