import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { openDatabase } from '../backend/db.js';

// A whole-database move, never a delete or in-place purge. Keep DB/WAL/SHM
// together and require the backend and game to be offline before proceeding.
export function archiveLegacyDatabase(filename,{apply=false,offlineConfirmed=false}={}) {
  filename=path.resolve(filename);
  if(!fs.existsSync(filename))throw new Error('工作数据库不存在');
  if(apply&&!offlineConfirmed)throw new Error('必须先确认游戏和后端均已退出');
  const old=new DatabaseSync(filename,{readOnly:true});
  let settings,summary;
  try {
    old.exec('PRAGMA query_only=ON;BEGIN');
    if(old.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='database_archives'").get()&&old.prepare('SELECT 1 FROM database_archives LIMIT 1').get())throw new Error('工作库已带旧库归档索引，拒绝重复归档');
    if(old.prepare("SELECT 1 FROM collector_sessions WHERE json_extract(info_json,'$.modVersion') NOT IN ('0.3.0','0.3.1') LIMIT 1").get())throw new Error('已有新版本会话，拒绝将新数据按旧版归档');
    settings=old.prepare("SELECT value_json FROM app_settings WHERE key='config'").get()?.value_json;
    summary={reason:'0.4.0家庭分层抽样启用前的完整历史库',sessions:old.prepare('SELECT s.session_key,s.timeline_id,c.current_name city,json_extract(s.info_json,\'$.modVersion\') version FROM collector_sessions s JOIN timelines t ON t.id=s.timeline_id JOIN cities c ON c.city_key=t.city_key').all(),subjects:old.prepare('SELECT COUNT(*) n FROM subjects').get().n,snapshots:old.prepare('SELECT COUNT(*) n FROM subject_snapshots').get().n};
    old.exec('ROLLBACK');
  } finally {old.close();}
  const files=['','-wal','-shm'].map(suffix=>filename+suffix).filter(file=>fs.existsSync(file));
  const beforeBytes=files.reduce((total,file)=>total+fs.statSync(file).size,0);
  if(!apply)return {apply:false,filename,beforeBytes,summary};
  const stamp=new Date().toISOString().replace(/[:.]/g,'-'),directory=path.join(path.dirname(filename),'回收站',`legacy-before-040-${stamp}`);
  fs.mkdirSync(directory,{recursive:true});
  const moved=[];
  try {
    for(const file of files){const target=path.join(directory,path.basename(file));fs.renameSync(file,target);moved.push({file,target});}
  } catch(error) {
    for(const entry of moved.reverse())if(!fs.existsSync(entry.file))fs.renameSync(entry.target,entry.file);
    throw error;
  }
  const archive=path.join(directory,path.basename(filename));
  fs.writeFileSync(path.join(directory,'archive-info.json'),JSON.stringify({archivedAt:stamp,filename:archive,beforeBytes,summary},null,2),{flag:'wx'});
  const db=openDatabase(filename);
  try {
    if(settings)db.prepare("INSERT INTO app_settings VALUES('config',?)").run(settings);
    db.prepare('INSERT INTO database_archives VALUES(?,?,?,?)').run(stamp,path.relative(path.dirname(filename),archive),new Date().toISOString(),JSON.stringify(summary));
  } finally {db.close();}
  return {apply:true,archive,beforeBytes,newDatabaseBytes:fs.statSync(filename).size,summary};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const apply=process.argv.includes('--apply');
  if(apply){
    let online=false;try{await fetch(`http://127.0.0.1:${Number(process.env.PORT)||3210}/api/health`,{signal:AbortSignal.timeout(1500)});online=true;}catch{}
    if(online)throw new Error('请先停止本项目后端，保留所有数据后再归档');
    if(process.platform==='win32'&&execFileSync('tasklist',['/FI','IMAGENAME eq Cities2.exe','/FO','CSV','/NH'],{encoding:'utf8'}).includes('Cities2.exe'))throw new Error('请先退出游戏，不能在采集中归档');
  }
  console.log(JSON.stringify(archiveLegacyDatabase(process.env.DATABASE_PATH||'data/skyline.db',{apply,offlineConfirmed:apply}),null,2));
}
