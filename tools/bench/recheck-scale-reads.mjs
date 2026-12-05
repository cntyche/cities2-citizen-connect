// Reuse a retained scale DB; copy first, drain recovered writer work, then time
// the same HTTP requests. No rebuild, no original fixture or production writes.
import fs from 'node:fs';
import { options,scratch,copyDatabase,readCorpus } from './lib.mjs';
import { openDatabase } from '../../backend/db.js';
import { createServer } from '../../backend/server.js';
const opt=options({corpus:'artifacts/bench/corpus.ndjson.gz'});
if(!opt.db||!opt.out)throw new Error('--db and --out required');delete process.env.OPENAI_API_KEY;
const dir=scratch('scale-read-check'),file=copyDatabase(opt.db,dir),db=openDatabase(file),server=createServer({db});
try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const drainStart=performance.now();await server.v1.writer.call('derived.drain');const drainMs=performance.now()-drainStart;
  const binding=db.prepare('SELECT c.city_key cityKey,t.timeline_key timelineId FROM sessions s JOIN timelines t ON t.id=s.timeline JOIN cities c ON c.id=t.city LIMIT 1').get(),{captures}=readCorpus(opt.corpus);
  const first=(kind,domain)=>captures.find(c=>c.domain===domain&&c.payload.objects.some(o=>o.kind===kind&&o.relationsComplete))?.payload.objects.find(o=>o.kind===kind&&o.relationsComplete)?.subjectId;
  const building=first('building','building'),road=first('road','road'),district=first('district','district'),enc=encodeURIComponent,base=`http://127.0.0.1:${server.address().port}/api/v1/cities/${binding.cityKey}/timelines/${binding.timelineId}`;
  const paths=[['overview','/overview'],['citizens (all)','/citizens?scope=all'],['buildings','/buildings'],['building profile',`/buildings/${enc(building)}`],['building history',`/buildings/${enc(building)}/history`],['building tenants',`/buildings/${enc(building)}/tenants`],['businesses','/businesses'],['map/layers','/map/layers'],['districts','/districts'],['district profile',`/districts/${enc(district)}`],['road profile',`/roads/${enc(road)}`],['rankings building-rent','/rankings/building-rent'],['rankings company-profit','/rankings/company-profit'],['rankings road-pressure','/rankings/road-pressure'],['land-values','/land-values'],['search',`/search?q=${enc('街')}`],['feed','/feed'],['status',null]],timings=[];
  for(const[label,suffix]of paths){const runsMs=[];let utf8Bytes,characters,features,items;for(let i=0;i<3;i++){const start=performance.now(),res=await fetch(suffix?base+suffix:base.replace(/\/cities\/.*$/,'/status')),body=await res.text();if(!res.ok)throw new Error(label+' HTTP '+res.status);runsMs.push(+(performance.now()-start).toFixed(3));utf8Bytes=Buffer.byteLength(body);characters=body.length;if(label==='map/layers')features=JSON.parse(body).items.find(layer=>layer.kind==='entities').features.length;if(label==='building history')items=JSON.parse(body).items.length;}timings.push({path:'GET '+label,ms:+[...runsMs].sort((a,b)=>a-b)[1].toFixed(1),runsMs,utf8Bytes,KiB:+(characters/1024).toFixed(0),...(features==null?{}:{features}),...(items==null?{}:{items})});}
  const result={source:opt.db,file,corpus:opt.corpus,measurement:'same three-request HTTP medians; derived.drain before all reads; all raw request samples retained',drainMs:+drainMs.toFixed(2),posts:db.prepare('SELECT COUNT(*) n FROM posts').get().n,comments:db.prepare('SELECT COUNT(*) n FROM comments').get().n,timings};fs.writeFileSync(opt.out,JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{await new Promise(resolve=>server.close(resolve));await server.writerShutdown;db.close();}
