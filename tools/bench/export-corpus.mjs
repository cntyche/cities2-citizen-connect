// Exports complete raw captures from schema v5/v6 into a gzip NDJSON
// corpus, so every benchmark can replay the same real game data on any newer schema.
// Usage: node tools/bench/export-corpus.mjs --source data/skyline.db --out artifacts/bench/corpus.ndjson.gz
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { options, scratch, removeScratch, copyDatabase, tableExists } from './lib.mjs';
import { readRawPart } from '../../backend/store/raw-archive.js';

const opt = options({ source: 'data/skyline.db', out: 'artifacts/bench/corpus.ndjson.gz' });
const original = path.resolve(opt.source), dir = scratch('export');
try {
  const db = new DatabaseSync(copyDatabase(original, dir), { readOnly: true });
  const v6=tableExists(db,'sessions');
  const archiveSource=path.join(path.dirname(original),'raw-archive.db');
  const archiveFile=v6&&fs.existsSync(archiveSource)?copyDatabase(archiveSource,dir):path.join(dir,'raw-archive.db');
  for (const table of ['captures', 'capture_parts', v6?'sessions':'collector_sessions', 'timelines', 'cities']) if (!tableExists(db, table)) throw new Error(`源库缺少 ${table}，导出支持 schema v5/v6`);
  const sessions = db.prepare(v6?'SELECT s.session_key sessionKey,s.capabilities_json,s.info_json,c.current_name cityName FROM sessions s JOIN timelines t ON t.id=s.timeline JOIN cities c ON c.id=t.city ORDER BY s.id':'SELECT s.session_key sessionKey, s.capabilities_json, s.info_json, c.current_name cityName FROM collector_sessions s JOIN timelines t ON t.id=s.timeline_id JOIN cities c ON c.city_key=t.city_key ORDER BY s.rowid').all()
    .map(s => ({ sessionKey: s.sessionKey, cityName: s.cityName, capabilities: JSON.parse(s.capabilities_json || '{}'), modVersion: JSON.parse(s.info_json || '{}').modVersion ?? null }));
  const archives = tableExists(db, 'capture_archives') ? new Map(db.prepare('SELECT capture_id, path FROM capture_archives').all().map(r => [r.capture_id, r.path])) : new Map();
  const statement=db.prepare(v6?'SELECT c.capture_key,c.kind,c.quality_json,p.part part_index,p.payload FROM capture_parts p JOIN captures c ON c.id=p.capture WHERE c.complete=1 ORDER BY p.id':"SELECT c.capture_key, c.kind, c.quality_json, p.part_index, p.payload FROM capture_parts p JOIN captures c ON c.capture_key=p.capture_id WHERE c.status='complete' ORDER BY p.rowid"),rows=statement.iterate();
  const lines = [];
  let archived = 0;
  for (const row of rows) {
    if(v6){const raw=readRawPart(db,row.capture_key,row.part_index,{filename:archiveFile});if(!row.payload)archived++;lines.push(JSON.stringify({type:'capture',kind:row.kind,domain:JSON.parse(row.quality_json||'{}').domain??null,payload:JSON.parse(raw.toString('utf8'))}));continue;}
    let payload = row.payload;
    if (!payload?.length) {
      const relative = archives.get(row.capture_key);
      if (!relative) throw new Error(`分块原文缺失且无归档记录：${row.capture_key}/${row.part_index}`);
      payload = fs.readFileSync(path.join(path.dirname(original), relative, `${row.part_index}.json.gz`)); archived++;
    }
    lines.push(JSON.stringify({ type: 'capture', kind: row.kind, domain: JSON.parse(row.quality_json || '{}').domain ?? null, payload: JSON.parse(gunzipSync(payload).toString('utf8')) }));
  }
  db.close();
  const header = { type: 'header', format: 1, exportedAt: new Date().toISOString(), source: path.basename(original), sessions, captures: lines.length, fromArchiveFiles: archived };
  const out = path.resolve(opt.out);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, gzipSync([JSON.stringify(header), ...lines].join('\n') + '\n'), { flag: opt.force ? 'w' : 'wx' });
  console.log(JSON.stringify({ out, captures: lines.length, sessions: sessions.length, fromArchiveFiles: archived, bytes: fs.statSync(out).size }, null, 2));
} finally { removeScratch(dir); }
