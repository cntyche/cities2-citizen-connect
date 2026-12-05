import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { openDatabase } from '../backend/db.js';
const exists=(db,table)=>Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table));
function bytes(file){const stat=fs.statSync(file);return stat.isDirectory()?fs.readdirSync(file).reduce((sum,name)=>sum+bytes(path.join(file,name)),0):stat.size;}

export function archiveDatabase(filename,{apply=false,offlineConfirmed=false,moveFile=fs.renameSync}={}){
  filename=path.resolve(filename);if(!fs.existsSync(filename))throw new Error('工作数据库不存在');if(apply&&!offlineConfirmed)throw new Error('必须明确确认游戏和后端均已退出（--offline-confirmed）');
  const old=new DatabaseSync(filename,{readOnly:true});let settings,summary,archives;
  try{old.exec('PRAGMA query_only=ON;BEGIN');if(exists(old,'schema_migrations')&&old.prepare('SELECT 1 FROM schema_migrations WHERE version=6').get())throw new Error('工作库已为 v6，拒绝重复归档');if(!exists(old,'schema_migrations')||!old.prepare('SELECT 1 FROM schema_migrations WHERE version IN (3,4,5)').get())throw new Error('只支持 schema 3/4/5 的 0.4.x 工作库');
    if(!exists(old,'collector_sessions')||old.prepare("SELECT 1 FROM collector_sessions WHERE COALESCE(json_extract(info_json,'$.modVersion'),'') NOT IN ('0.4.0','0.4.1') LIMIT 1").get())throw new Error('会话版本必须全部为 0.4.0 或 0.4.1');
    settings=old.prepare("SELECT value_json FROM app_settings WHERE key='config'").get()?.value_json;archives=exists(old,'database_archives')?old.prepare('SELECT * FROM database_archives').all():[];
    summary={reason:'0.5.0 v6整数键存储启用前的完整历史库',sessions:old.prepare("SELECT s.session_key,s.timeline_id,c.current_name city,json_extract(s.info_json,'$.modVersion') version FROM collector_sessions s JOIN timelines t ON t.id=s.timeline_id JOIN cities c ON c.city_key=t.city_key").all(),subjects:old.prepare('SELECT COUNT(*) n FROM subjects').get().n,observations:old.prepare('SELECT COUNT(*) n FROM subject_snapshots').get().n,previousArchives:archives.length};old.exec('ROLLBACK');
  }finally{old.close();}
  const parent=path.dirname(filename),stamp=new Date().toISOString().replace(/[:.]/g,'-'),directory=path.join(parent,'回收站',`legacy-before-050-${stamp}`),files=['','-wal','-shm'].map(suffix=>filename+suffix).filter(file=>fs.existsSync(file));if(fs.existsSync(path.join(parent,'archive')))files.push(path.join(parent,'archive'));
  const manifest=files.map(file=>({file,target:path.join(directory,path.basename(file)),bytes:bytes(file)})),beforeBytes=manifest.reduce((sum,row)=>sum+row.bytes,0);
  if(!apply)return{apply:false,filename,directory,files:manifest,beforeBytes,summary};
  fs.mkdirSync(directory,{recursive:true});const moved=[];let fresh;
  try{
    for(const entry of manifest){moveFile(entry.file,entry.target);moved.push(entry);}
    fresh=openDatabase(filename);if(settings)fresh.prepare("INSERT INTO app_settings VALUES('config',?)").run(settings);for(const row of archives)fresh.prepare('INSERT INTO database_archives VALUES(?,?,?,?)').run(row.id,row.path,row.created_at,row.summary_json);const archive=path.join(directory,path.basename(filename));fresh.prepare('INSERT INTO database_archives VALUES(?,?,?,?)').run(stamp,path.relative(parent,archive),new Date().toISOString(),JSON.stringify(summary));fresh.close();fresh=null;
    const recovery=[`停止游戏和本项目后端。`,`把 ${filename} 及其 -wal/-shm（若存在）移入同级 回收站/v6-rollback-${stamp}/。`,`把 ${archive} 及归档内的 -wal/-shm、archive/ 按原名移回 ${parent}。`,'用 v0.4.0 代码和 0.4.x Mod 查看旧库；日常查看先复制整个归档目录，避免改动唯一原件。'];
    fs.writeFileSync(path.join(directory,'archive-info.json'),JSON.stringify({archivedAt:new Date().toISOString(),archive,files:manifest,beforeBytes,summary,recovery},null,2),{flag:'wx',flush:true});
    return{apply:true,archive,directory,beforeBytes,newDatabaseBytes:fs.statSync(filename).size,summary};
  }catch(error){try{fresh?.close();}catch{}
    // Keep any partially-created replacement, then restore every moved entry.
    if(moved.some(entry=>entry.file===filename)&&fs.existsSync(filename)){const failed=path.join(directory,'new-v6-failed');fs.mkdirSync(failed,{recursive:true});for(const suffix of ['','-wal','-shm'])if(fs.existsSync(filename+suffix))fs.renameSync(filename+suffix,path.join(failed,path.basename(filename)+suffix));}
    const failures=[];for(const entry of moved.reverse())try{fs.renameSync(entry.target,entry.file);}catch(rollback){failures.push(rollback.message);}if(failures.length)error.message+=`; 回滚需人工恢复：${failures.join('; ')}`;throw error;
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){const apply=process.argv.includes('--apply'),offlineConfirmed=process.argv.includes('--offline-confirmed');if(apply){if(!offlineConfirmed)throw new Error('请先退出游戏和后端，再显式传入 --offline-confirmed');let online=false;try{await fetch(`http://127.0.0.1:${Number(process.env.PORT)||3210}/api/health`,{signal:AbortSignal.timeout(1500)});online=true;}catch{}if(online)throw new Error('请先停止本项目后端，不能在采集中归档');if(process.platform==='win32'&&execFileSync('tasklist',['/FI','IMAGENAME eq Cities2.exe','/FO','CSV','/NH'],{encoding:'utf8'}).includes('Cities2.exe'))throw new Error('请先退出游戏');}console.log(JSON.stringify(archiveDatabase(process.env.DATABASE_PATH||'data/skyline.db',{apply,offlineConfirmed}),null,2));}
