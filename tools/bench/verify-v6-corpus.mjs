// Independent full-directory proof and an optional isolated browser fixture.
// Source must be an existing bench database; only a retained scratch copy opens.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { options,scratch,copyDatabase,readCorpus } from './lib.mjs';
import { openDatabase } from '../../backend/db.js';
import { createServer } from '../../backend/server.js';

const opt=options({corpus:'artifacts/bench/corpus.ndjson.gz'});
if(!opt.db||!path.resolve(opt.db).startsWith(path.resolve(process.env.LOCALAPPDATA,'Temp','citizen-connect')+path.sep))throw new Error('--db must name a retained citizen-connect temporary fixture');
delete process.env.OPENAI_API_KEY;
const dir=scratch('corpus-proof'),file=copyDatabase(opt.db,dir),db=openDatabase(file);
db.prepare("INSERT INTO app_settings VALUES('config',?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json").run(JSON.stringify({ai:{enabled:false}}));
const server=createServer({db}),original=server.listeners('request')[0];server.removeAllListeners('request');
server.on('request',(req,res)=>{if(req.url==='/__fixture/stop'&&req.method==='POST'){res.end('fixture stopped');server.closeAllConnections();server.close(()=>db.close());}else original(req,res);});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`,get=async suffix=>{const res=await fetch(origin+suffix);assert.equal(res.status,200,suffix);return res.json();};
try{
  const source=readCorpus(opt.corpus),expected=new Map();for(const {payload} of source.captures)for(const object of payload.objects){if(!expected.has(object.kind))expected.set(object.kind,new Set());expected.get(object.kind).add(object.subjectId);}
  const city=(await get('/api/v1/cities')).items[0],timeline=(await get(`/api/v1/cities/${city.id}/timelines`)).items[0],base=`/api/v1/cities/${city.id}/timelines/${timeline.id}`,collections={citizen:'citizens',household:'households',company:'companies',building:'buildings',road:'roads',district:'districts',transport:'transport'},directories=[];
  for(const [kind,resource] of Object.entries(collections)){
    let cursor='',ids=[],pages=0;do{const page=await get(`${base}/${resource}?scope=all&limit=200&cursor=${encodeURIComponent(cursor)}`);ids.push(...page.items.map(row=>row.id));cursor=page.nextCursor;pages++;assert.ok(pages<10000);}while(cursor);
    assert.deepEqual(ids,[...(expected.get(kind)||[])].sort(),`${kind} complete membership, ordering and cursor boundaries`);assert.equal(new Set(ids).size,ids.length);directories.push({kind,objects:ids.length,pages});
  }
  const map=await get(base+'/map/layers'),features=map.items.find(layer=>layer.kind==='entities').features,dataFields=new Set(['position','geometry','footprint','districtId','useType','tenantCount','rent','landValue','segmentCount']);let flatCoordinates=0;
  const flat=value=>{if(!Array.isArray(value))return;for(const item of value){if(Array.isArray(item))flat(item);else{assert.equal(typeof item,'number');assert.ok(Number.isFinite(item));assert.ok(Math.abs(item*10-Math.round(item*10))<1e-5);flatCoordinates++;}}};
  for(const feature of features){assert.deepEqual(Object.keys(feature).sort(),['subjectId','kind','observedFrame','name','data'].sort());for(const key of Object.keys(feature.data))assert.ok(dataFields.has(key),key);flat(feature.data.geometry);flat(feature.data.footprint);}
  const district=[...(expected.get('district')||[])][0],districtHistory=district?(await get(`${base}/districts/${district}/history`)).items:[];
  assert.equal(new Set(districtHistory.map(row=>row.observed_frame)).size,districtHistory.length,'district history frame union is unique without a value table');
  const proof={directories,totalObjects:directories.reduce((sum,row)=>sum+row.objects,0),mapFeatures:features.length,flatCoordinates,mapUtf8Bytes:Buffer.byteLength(JSON.stringify(map)),districtHistoryUnique:true,origin,scratch:dir,aiEnabled:false};
  if(opt.out)fs.writeFileSync(opt.out,JSON.stringify(proof,null,2));console.log(JSON.stringify(proof,null,2));
  if(!opt.serve){await new Promise(resolve=>server.close(resolve));db.close();}
}catch(error){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));db.close();throw error;}
