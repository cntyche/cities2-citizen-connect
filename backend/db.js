import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const METRICS = [
  'population', 'money', 'income', 'expense', 'workerCount', 'unemployed',
  'residentialDemand', 'commercialDemand', 'industrialDemand', 'officeDemand'
];

function refuseLegacy(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get()) return;
  const legacy = db.prepare('SELECT version FROM schema_migrations WHERE version IN (3,4,5) ORDER BY version DESC LIMIT 1').get();
  if (legacy) throw new Error(`检测到 0.4.0 工作库（schema ${legacy.version}），请先运行 node tools/archive-database.mjs`);
}

export function openDatabase(filename = process.env.DATABASE_PATH || path.join(process.cwd(), 'data', 'skyline.db'),{pageSize=4096,readOnly=false}={}) {
  if (readOnly) {
    const db = new DatabaseSync(filename, { readOnly: true });
    try { refuseLegacy(db); db.exec('PRAGMA busy_timeout=5000; PRAGMA query_only=ON;'); }
    catch (error) { db.close(); throw error; }
    return db;
  }
  // Inspect an existing file with an explicitly read-only connection before a
  // writer is constructed or any PRAGMA/migration is allowed to run.
  if(filename!==':memory:'&&fs.existsSync(filename)){
    const probe=new DatabaseSync(filename,{readOnly:true});
    try{
      refuseLegacy(probe);
    }finally{probe.close();}
  }
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  // Do not create or alter anything before the legacy refusal check.  A v5
  // database is an archive candidate, not a migration input.
  const hasSchema = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get());
  if (hasSchema) {
    const legacy = db.prepare('SELECT version FROM schema_migrations WHERE version IN (3,4,5) ORDER BY version DESC LIMIT 1').get();
    if (legacy) {
      db.close();
      throw new Error(`检测到 0.4.0 工作库（schema ${legacy.version}），请先运行 node tools/archive-database.mjs`);
    }
  }
  if(!hasSchema){if(![1024,2048,4096,8192].includes(pageSize))throw new Error('无效 SQLite page_size');db.exec(`PRAGMA page_size=${pageSize}`);}
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA journal_size_limit = 67108864;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS city_saves (
      id INTEGER PRIMARY KEY, save_id TEXT NOT NULL UNIQUE, city_name TEXT NOT NULL,
      first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS snapshots (
      id INTEGER PRIMARY KEY, city_id INTEGER NOT NULL REFERENCES city_saves(id),
      collected_at_utc TEXT NOT NULL, game_date TEXT NOT NULL, game_time TEXT,
      frame_index INTEGER, selected_speed REAL, paused INTEGER NOT NULL DEFAULT 0,
      population REAL, money REAL, income REAL, expense REAL, worker_count REAL,
      unemployed REAL, residential_demand REAL, commercial_demand REAL,
      industrial_demand REAL, office_demand REAL, raw_json TEXT NOT NULL,
      economy_json TEXT, districts_json TEXT,
      company_profit REAL, company_rent_paid REAL, budget_expense REAL,
      UNIQUE(city_id, collected_at_utc, frame_index)
    );
    CREATE INDEX IF NOT EXISTS snapshots_lookup ON snapshots(city_id, game_date, collected_at_utc);
    CREATE TABLE IF NOT EXISTS daily_stats (
      id INTEGER PRIMARY KEY, city_id INTEGER NOT NULL REFERENCES city_saves(id), game_date TEXT NOT NULL,
      sample_count INTEGER NOT NULL, data_quality TEXT NOT NULL,
      first_population REAL, last_population REAL, average_population REAL, population_change REAL, population_change_rate REAL,
      first_money REAL, last_money REAL, average_money REAL, money_change REAL, money_change_rate REAL,
      average_income REAL, average_expense REAL, first_unemployed REAL, last_unemployed REAL,
      average_unemployed REAL, unemployment_rate REAL, paused_sample_count INTEGER NOT NULL DEFAULT 0,
      created_at_utc TEXT NOT NULL, UNIQUE(city_id, game_date)
    );
    CREATE TABLE IF NOT EXISTS daily_reports (
      id INTEGER PRIMARY KEY, city_id INTEGER NOT NULL REFERENCES city_saves(id), game_date TEXT NOT NULL,
      stats_json TEXT NOT NULL, ai_markdown TEXT, ai_status TEXT NOT NULL,
      ai_model TEXT, error TEXT, created_at_utc TEXT NOT NULL, updated_at_utc TEXT NOT NULL,
      UNIQUE(city_id, game_date)
    );
    CREATE TABLE IF NOT EXISTS district_rents (
      id INTEGER PRIMARY KEY, city_id INTEGER NOT NULL REFERENCES city_saves(id),
      collected_at_utc TEXT NOT NULL, game_date TEXT NOT NULL,
      district_name TEXT NOT NULL, rent REAL, properties INTEGER,
      UNIQUE(city_id, collected_at_utc, district_name)
    );
    CREATE INDEX IF NOT EXISTS district_rents_lookup ON district_rents(city_id, game_date, collected_at_utc);
  `);
  // Additive migration for databases created before economy/district collection existed.
  const columns = new Set(db.prepare('PRAGMA table_info(snapshots)').all().map(column => column.name));
  for (const [name, type] of [['economy_json', 'TEXT'], ['districts_json', 'TEXT'], ['company_profit', 'REAL'], ['company_rent_paid', 'REAL'], ['budget_expense', 'REAL']]) {
    if (!columns.has(name)) db.exec(`ALTER TABLE snapshots ADD COLUMN ${name} ${type}`);
  }
  db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL, description TEXT NOT NULL)');
  if (!db.prepare('SELECT 1 FROM schema_migrations WHERE version=6').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(fs.readFileSync(fileURLToPath(new URL('./migrations/006-v6.sql', import.meta.url)), 'utf8'));
      db.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(6, new Date().toISOString(), 'v6 integer-key storage, interval observations and value tables');
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  return db;
}

export function closeDatabase(db) { db.close(); }
