import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { openDatabase } from '../backend/db.js';
import { createV1 } from '../backend/routes/v1.js';
import { statements } from '../backend/services/common.js';

test('connection pragmas and cached synchronous statements remain isolated by database', () => {
  const db = openDatabase(':memory:'), other = openDatabase(':memory:');
  try {
    assert.equal(db.prepare('PRAGMA synchronous').get().synchronous, 1);
    assert.equal(db.prepare('PRAGMA journal_size_limit').get().journal_size_limit, 67108864);
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    assert.equal(db.prepare('PRAGMA busy_timeout').get().timeout, 5000);
    let prepares = 0;
    const original = db.prepare.bind(db);
    db.prepare = sql => { prepares++; return original(sql); };
    const sql = 'SELECT ? value', prepare = statements(db);
    assert.equal(prepare(sql).get(10).value, 10);
    assert.equal(statements(db)(sql).all(20)[0].value, 20);
    assert.equal(prepares, 1);
    assert.equal(prepare(sql).iterate, undefined, 'active iterators cannot use the shared statement');
    const insert = 'INSERT INTO city_saves(save_id,city_name,first_seen_at,last_seen_at) VALUES(?,?,?,?)';
    prepare(insert).run('a', 'A', 'now', 'now'); prepare(insert).run('b', 'B', 'now', 'now');
    assert.equal(prepares, 2);
    assert.equal(statements(other)('SELECT COUNT(*) n FROM city_saves').get().n, 0);
    assert.equal(prepare('SELECT COUNT(*) n FROM city_saves').get().n, 2);
  } finally { db.close(); other.close(); }
});

test('independent iterators survive GC while the same SQL is reused by synchronous queries', () => {
  const helper = new URL('../backend/services/common.js', import.meta.url).href;
  const result = spawnSync(process.execPath, ['--no-warnings', '--expose-gc', '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { DatabaseSync } from 'node:sqlite';
    import { statements } from ${JSON.stringify(helper)};
    const db = new DatabaseSync(':memory:'), prepare = statements(db);
    const sql = 'WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<10) SELECT x FROM n';
    const statement = db.prepare(sql), second = db.prepare(sql), rows = [];
    const iterator = second.iterate();
    for (const row of statement.iterate()) {
      globalThis.gc();
      assert.equal(prepare(sql).get().x, 1);
      assert.equal(prepare(sql).all().length, 10);
      assert.equal(iterator.next().value.x, row.x);
      rows.push(row.x);
    }
    assert.equal(iterator.next().done, true);
    assert.equal(statement.sourceSQL, sql); assert.equal(second.sourceSQL, sql);
    assert.deepEqual(rows, [1,2,3,4,5,6,7,8,9,10]);
    db.close();
  `], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});

function fixture(t) {
  const db = openDatabase(':memory:'), app = createV1(db), sessionId = randomUUID();
  t.after(() => { app.stop(); db.close(); });
  const binding = app.identity.hello({ sessionId, cityName: '事务测试', supportedSchemas: [3], worldLoaded: true });
  const objects = Array.from({ length: 12 }, (_, index) => ({ subjectId: `${sessionId}:${index + 1}:1`, entityRef: { sessionId, index: index + 1, version: 1 }, kind: 'citizen', name: { displayName: `市民${index + 1}` }, observedFrame: 100, relationsComplete: true, data: { householdId: `家庭${index + 1}` } }));
  const payload = { schemaVersion: 3, ...binding, sessionId, messageId: randomUUID(), captureId: randomUUID(), kind: 'entity_directory', partIndex: 0, partCount: 1, gameDate: '2037-01-01', gameTime: '08:00:00', collectedAtUtc: new Date().toISOString(), frameStart: 100, frameEnd: 100, objects, relations: [], metrics: [] };
  app.ingestion.ingest(payload);
  const source = sourceEventId => ({ sourceEventId, sourceKind: 'game_chirp', senderId: objects[0].subjectId, createdFrame: 100, detectedFrame: 100, rawText: sourceEventId, textStatus: 'resolved', gameDate: payload.gameDate });
  const chirps = ids => app.ingestion.ingest({ ...payload, messageId: randomUUID(), captureId: randomUUID(), kind: 'events', objects: [], events: ids.map(source) });
  return { db, app, binding, source, chirps };
}

test('each chirp commits with its comments, rolls back a failed chirp, and retries idempotently', t => {
  const f = fixture(t); f.chirps(['first', 'second']);
  f.db.exec(`
    CREATE TEMP TABLE content_failure(enabled INTEGER);
    INSERT INTO content_failure VALUES(1);
    CREATE TEMP TRIGGER reject_comment BEFORE INSERT ON comments
    WHEN (SELECT enabled FROM content_failure)=1 AND (SELECT source_id FROM posts WHERE id=NEW.post_id)='second'
    BEGIN SELECT RAISE(ABORT,'test comment failure'); END;
  `);
  assert.throws(() => f.app.content.processTimeline(f.binding.timelineId), /test comment failure/);
  const first = f.db.prepare("SELECT * FROM posts WHERE source_id='first'").get();
  const comments = f.db.prepare('SELECT * FROM comments WHERE post_id=? ORDER BY id').all(first.id);
  assert.ok(comments.length >= 3);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM posts').get().n, 1);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM context_bundles WHERE source_event_id='second'").get().n, 0);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM ai_jobs WHERE context_id NOT IN (SELECT id FROM posts) AND type='post'").get().n, 0);
  f.db.exec('UPDATE content_failure SET enabled=0');
  f.app.content.processTimeline(f.binding.timelineId);
  const counts = f.db.prepare('SELECT (SELECT COUNT(*) FROM posts) posts,(SELECT COUNT(*) FROM comments) comments,(SELECT COUNT(*) FROM context_bundles) bundles').get();
  assert.equal(counts.posts, 2);
  assert.deepEqual(f.db.prepare('SELECT * FROM comments WHERE post_id=? ORDER BY id').all(first.id), comments);
  f.app.content.processTimeline(f.binding.timelineId);
  assert.deepEqual(f.db.prepare('SELECT (SELECT COUNT(*) FROM posts) posts,(SELECT COUNT(*) FROM comments) comments,(SELECT COUNT(*) FROM context_bundles) bundles').get(), counts);
});

test('a source ID posted on another timeline does not suppress the current timeline', t => {
  const f = fixture(t), other = f.app.identity.hello({ sessionId: randomUUID(), supportedSchemas: [3], worldLoaded: true });
  const source = f.source('same-source');
  f.app.content.createPost(source, 'game_chirp', other.timelineId, source.gameDate);
  f.chirps(['same-source']); f.app.content.processTimeline(f.binding.timelineId);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM posts WHERE timeline_id=? AND source_id=?').get(f.binding.timelineId, source.sourceEventId).n, 1);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM posts WHERE timeline_id=? AND source_id=?').get(other.timelineId, source.sourceEventId).n, 1);
});
