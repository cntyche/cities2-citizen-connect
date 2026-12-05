import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
export function tempDirectory(label){const root=path.join(os.tmpdir(),'citizen-connect');fs.mkdirSync(root,{recursive:true});return fs.mkdtempSync(path.join(root,`skyline-test-${label}-`));}
export function legacyDatabase(file){const db=new DatabaseSync(file);db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,applied_at TEXT NOT NULL,description TEXT NOT NULL)');for(const version of ['003-citizen-connect.sql','004-neighborhoods.sql','005-sampling-storage.sql']){db.exec(fs.readFileSync(new URL(`../backend/migrations/回收站/${version}`,import.meta.url),'utf8'));db.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(Number(version.slice(0,3)),'2026','fixture');}db.exec("INSERT INTO cities VALUES('city','历史测试',NULL,'unassociated_session','2026');INSERT INTO timelines VALUES('timeline','city',NULL,NULL,'new_session','2026');INSERT INTO collector_sessions(session_key,timeline_id,capabilities_json,info_json) VALUES('session','timeline','{}','{\"modVersion\":\"0.4.0\"}');");return db;}
