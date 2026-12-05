// Space report for a database (copied to a scratch folder first, never opened in place):
// bytes per table including its indexes, rows, bytes/row, and the largest b-trees.
// Usage: node tools/bench/db-size-report.mjs --db data/skyline.db [--top 25]
import { DatabaseSync } from 'node:sqlite';
import { options, scratch, removeScratch, copyDatabase, mib, pageBytes } from './lib.mjs';
import { readPageStats } from './page-stats.mjs';

const opt = options({ db: 'data/skyline.db', top: '25' });
const dir = scratch('size');
try {
  const db = new DatabaseSync(copyDatabase(opt.db, dir), { readOnly: true });
  const owners = new Map(db.prepare('SELECT name, tbl_name, type FROM sqlite_schema').all().map(r => [r.name, r]));
  const { source: spaceAccounting, rows: stats } = readPageStats(db);
  const total = pageBytes(db), perTable = new Map();
  for (const s of stats) { const t = owners.get(s.name)?.tbl_name || s.name; perTable.set(t, (perTable.get(t) || 0) + s.bytes); }
  console.log(JSON.stringify({ db: opt.db, MiB: mib(total), freePages: db.prepare('PRAGMA freelist_count').get().freelist_count, journal: db.prepare('PRAGMA journal_mode').get().journal_mode, spaceAccounting }));
  console.table([...perTable].sort((a, b) => b[1] - a[1]).slice(0, Number(opt.top)).map(([table, bytes]) => {
    let rows = null; try { rows = db.prepare(`SELECT COUNT(*) n FROM "${table}"`).get().n; } catch {}
    return { table, MiB: mib(bytes), share: `${(100 * bytes / total).toFixed(1)}%`, rows, bytesPerRow: rows ? Math.round(bytes / rows) : null };
  }));
  console.table(stats.slice(0, Number(opt.top)).map(s => ({ btree: s.name, type: owners.get(s.name)?.type, table: owners.get(s.name)?.tbl_name, MiB: mib(s.bytes) })));
  db.close();
} finally { if (!opt.keep) removeScratch(dir); else console.log('scratch kept:', dir); }
