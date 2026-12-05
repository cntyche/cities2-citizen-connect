// Opt-in benchmark-only reproducibility and one bounded SQL profile. Inherited
// by the real writer worker; never imported by backend production code.
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { isMainThread } from 'node:worker_threads';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
const require = createRequire(import.meta.url), crypto = require('node:crypto');
let sequence = 0;
crypto.randomUUID = () => { const hex = crypto.createHash('sha256').update(`content-proof:${isMainThread ? 'main' : 'writer'}:${sequence++}`).digest('hex'); return `${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-a${hex.slice(17,20)}-${hex.slice(20,32)}`; };
syncBuiltinESMExports();
if (!isMainThread && process.env.SKYLINE_CONTENT_PROFILE) {
  const original = DatabaseSync.prototype.prepare, totals = new Map();
  let posts = 0, started, ended = false;
  DatabaseSync.prototype.prepare = function(sql) {
    const statement = original.call(this,sql);
    return new Proxy(statement,{get(target,key){const value=target[key];if(typeof value!=='function')return value;return(...args)=>{
      if(sql.startsWith('SELECT * FROM source_chirps WHERE')&&key==='get') {
        if(++posts===1)started=performance.now();
        if(posts===31&&!ended){ended=true;fs.writeFileSync(process.env.SKYLINE_CONTENT_PROFILE,JSON.stringify({posts:30,wallMs:performance.now()-started,sql:[...totals.values()].sort((a,b)=>b.ms-a.ms)},null,2));}
      }
      const t=performance.now();try{return value.apply(target,args);}finally{if(started&&!ended&&['get','all','run'].includes(key)){let entry=totals.get(sql);if(!entry)totals.set(sql,entry={sql,calls:0,ms:0});entry.calls++;entry.ms+=performance.now()-t;}}
    };}});
  };
}
