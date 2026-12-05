import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { btreePageStats, readPageStats } from '../tools/bench/page-stats.mjs';
import { copyDatabase } from '../tools/bench/lib.mjs';
import { tempDirectory } from './fixtures.js';

test('benchmark page accounting covers interior, overflow, free and committed WAL pages', () => {
  const dir = tempDirectory('page-stats');
  const file = path.join(dir, 'pages.db'), db = new DatabaseSync(file);
  let copied;
  try {
    db.exec('PRAGMA page_size=1024; PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE samples(id INTEGER PRIMARY KEY, label TEXT, data BLOB); CREATE INDEX sample_labels ON samples(label); BEGIN');
    const insert = db.prepare('INSERT INTO samples VALUES(?,?,?)');
    for (let i = 0; i < 600; i++) insert.run(i, String(i).padStart(400, 'x'), Buffer.alloc(3000, i % 256));
    db.exec('COMMIT');
    const before = btreePageStats(db);
    assert.ok(before.find(row => row.name === 'samples').bytes > 600 * 3000);
    assert.ok(before.find(row => row.name === 'sample_labels').bytes > 1024);
    db.exec('DELETE FROM samples WHERE id>=400');
    // Copy while the committed data is still in WAL, like db-size-report does.
    const target = path.join(dir, 'copy'); fs.mkdirSync(target);
    copied = new DatabaseSync(copyDatabase(file, target), { readOnly: true });
    const stats = btreePageStats(copied);
    assert.deepEqual(stats, btreePageStats(db));
    const pages = copied.prepare('PRAGMA page_count').get().page_count;
    const free = copied.prepare('PRAGMA freelist_count').get().freelist_count;
    assert.ok(free > 0);
    assert.equal(stats.reduce((sum, row) => sum + row.bytes, 0) + free * 1024, pages * 1024);
    assert.ok(stats.find(row => row.name === 'samples').payload >= 400 * 3000);
    const native = readPageStats(copied);
    if (native.source === 'dbstat') assert.deepEqual(native.rows.map(row => ({ ...row })).sort((a, b) => a.name.localeCompare(b.name)), [...stats].sort((a, b) => a.name.localeCompare(b.name)));
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    assert.deepEqual(btreePageStats(db), stats);
  } finally { copied?.close(); db.close(); }
  // Keep the isolated fixture: this repository does not delete files.
});
