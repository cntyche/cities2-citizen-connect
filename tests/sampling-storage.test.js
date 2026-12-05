import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { openDatabase } from '../backend/db.js';
import { createServer } from '../backend/server.js';
import { createV1 } from '../backend/routes/v1.js';
import { subjectAt, buildContext, contextFacts } from '../backend/services/context.js';
import { districtStatistics } from '../backend/services/districts.js';
import { validateSettings } from '../backend/config.js';
import { archiveDatabase } from '../tools/archive-database.mjs';
import { tempDirectory,legacyDatabase } from './fixtures.js';
import { readRawPart } from '../backend/store/raw-archive.js';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';

function fixture(t,filename=':memory:',capabilities={}) {
  const db=openDatabase(filename),app=createV1(db),sessionId=randomUUID(),binding=app.identity.hello({sessionId,cityName:'抽样测试',supportedSchemas:[3],worldLoaded:true,capabilities});
  t.after(async()=>{await app.stop();db.close();});
  const object=(n,kind,data={},frame=100,sampling)=>({subjectId:`${sessionId}:${n}:1`,entityRef:{sessionId,index:n,version:1},kind,name:{displayName:`对象${n}`,nameSource:'custom'},observedFrame:frame,observedGameTime:'08:00:00',relationsComplete:true,data,...(sampling?{sampling}:{})});
  const payload=(objects,frame=100,quality={},relations=[])=>({schemaVersion:3,...binding,sessionId,messageId:randomUUID(),captureId:randomUUID(),kind:'entity_directory',partIndex:0,partCount:1,gameDate:'2000-01-11',gameTime:'08:00:00',collectedAtUtc:new Date().toISOString(),frameStart:100,frameEnd:frame,objects,relations,metrics:[],quality});
  return {db,app,binding,object,payload};
}
async function fileFixture(t,filename,capabilities={}) {
  const db=openDatabase(filename),app=createV1(db),sessionId=randomUUID(),binding=await app.identity.hello({sessionId,cityName:'抽样测试',supportedSchemas:[3],worldLoaded:true,capabilities});
  t.after(async()=>{await app.stop();db.close();});
  const object=(n,kind,data={},frame=100,sampling)=>({subjectId:`${sessionId}:${n}:1`,entityRef:{sessionId,index:n,version:1},kind,name:{displayName:`对象${n}`,nameSource:'custom'},observedFrame:frame,observedGameTime:'08:00:00',relationsComplete:true,data,...(sampling?{sampling}:{})});
  const payload=(objects,frame=100,quality={},relations=[])=>({schemaVersion:3,...binding,sessionId,messageId:randomUUID(),captureId:randomUUID(),kind:'entity_directory',partIndex:0,partCount:1,gameDate:'2000-01-11',gameTime:'08:00:00',collectedAtUtc:new Date().toISOString(),frameStart:100,frameEnd:frame,objects,relations,metrics:[],quality});
  return {db,app,binding,object,payload};
}

test('unchanged content shares a state while history and evidence preserve observation times',t=>{
  const f=fixture(t),a=f.object(1,'citizen',{health:80,position:{x:1,z:2},householdId:null});
  const one=f.payload([a]);f.app.ingestion.ingest(one);
  const two={...f.payload([{...a,observedFrame:200,observedGameTime:'09:00:00'}],200),gameTime:'09:00:00'};f.app.ingestion.ingest(two);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM states').get().n,1);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM observations').get().n,1);
  assert.equal(f.db.prepare('SELECT confirmations FROM observations').get().confirmations,2);
  assert.equal(subjectAt(f.db,a.subjectId,150).observedFrame,100);
  assert.equal(subjectAt(f.db,a.subjectId,250).snapshot.observedGameTime,'09:00:00');
  assert.equal(subjectAt(f.db,a.subjectId).snapshot.data.householdId,null);
  f.app.ingestion.ingest(f.payload([{...a,observedFrame:300,data:{health:10}}],300));
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM states').get().n,2);
  const context=buildContext(f.db,{timelineId:f.binding.timelineId,sourceEventId:'e',senderId:a.subjectId,frame:200,rawText:'我今天散步'});
  const stored=JSON.parse(f.db.prepare('SELECT facts_json FROM context_bundles WHERE id=?').get(context.id).facts_json);
  assert.ok(stored.some(fact=>fact.valueRef?.kind==='obs'));
  assert.equal(contextFacts(f.db,context.id).find(fact=>fact.field==='author').value.health,80);
  const job=f.app.ai.enqueue('post','post',1,{...context,timelineId:f.binding.timelineId,gameDate:'2000-01-11'});
  const input=JSON.parse(job.input_json);assert.equal(input.contextRef,context.id);assert.equal(input.facts,undefined);
});

test('related identity reobservations do not grow snapshots or replace detailed names and data',t=>{
  const f=fixture(t),a=f.object(1,'building',{tenantCount:2});f.app.ingestion.ingest(f.payload([a]));
  f.app.ingestion.ingest(f.payload([{...a,observedFrame:200,name:{displayName:'旧骨架名'},data:{},quality:{availability:'partial',reason:'related_identity'}}],200));
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM observations').get().n,1);
  assert.equal(subjectAt(f.db,a.subjectId).nameAtCapture,'对象1');
  assert.equal(subjectAt(f.db,a.subjectId).snapshot.data.tenantCount,2);
});

test('sample population is never a district total, unequal inclusion is weighted and supplements excluded',t=>{
  const f=fixture(t),scanId=randomUUID(),d=f.object(1,'district',{geometry:[]}),b=f.object(2,'building',{districtId:d.subjectId});
  const sampling=p=>({policy:'household-v1',selected:true,scanId,groupId:'building:test',probability:p});
  const a=f.object(3,'citizen',{health:10,homeDistrictId:d.subjectId},100,sampling(.1)),c=f.object(4,'citizen',{health:100,homeDistrictId:d.subjectId},100,sampling(.5)),extra=f.object(5,'citizen',{health:999,homeDistrictId:d.subjectId},100,{selected:false,reason:'chirp_author'});
  const h=f.object(6,'household',{income:100,propertyId:b.subjectId},100,sampling(.1));
  f.app.ingestion.ingest(f.payload([d,b,a,c,extra,h],100,{domain:'household_sample',samplingPolicy:'household-v1',incremental:true,scanId,total:3,processed:3,scanComplete:true,selectedHouseholds:1,populationHouseholds:10}));
  const district=districtStatistics(f.db,f.binding.timelineId)[0];
  assert.equal(district.population,null);assert.equal(district.rent,null);assert.equal(district.samplePopulation,2);assert.equal(district.sampleHouseholds,1);
  assert.equal(district.observedBuildingRent,null);
  assert.equal(district.weightedHealth,25);assert.equal(district.weightedHouseholdIncome,100);
  const board=f.app.analytics.ranking(f.binding.timelineId,'citizen-health');assert.equal(board.quality.scope,'sample_households');assert.equal(board.items.length,2);assert.equal(board.items[0].value,100);
  f.app.ingestion.ingest(f.payload([{...a,observedFrame:200,sampling:{...sampling(.1),scanId:'next-scan'}}],200,{domain:'household_sample',incremental:true,scanId:'next-scan',total:3,processed:1,scanComplete:false}));
  assert.equal(districtStatistics(f.db,f.binding.timelineId)[0].weightedHealth,null);
  assert.equal(districtStatistics(f.db,f.binding.timelineId,100)[0].weightedHealth,25);
});

test('cold raw capture storage preserves retries, conflicts and staging batches',async t=>{
  const folder=tempDirectory('retention');
  const f=await fileFixture(t,path.join(folder,'skyline.db')),a=f.object(1,'citizen',{health:80}),p=f.payload([a]);await f.app.ingestion.ingest(p);
  const staging={...f.payload([a]),partCount:2};await f.app.ingestion.ingest(staging);
  const result=await f.app.writer.call('archive.raw',{options:{before:'2999-01-01',limit:20}});assert.equal(result.captures,1);assert.ok(result.bytes>0);
  assert.equal(f.db.prepare('SELECT payload,pack FROM capture_parts WHERE capture=(SELECT id FROM captures WHERE capture_key=?)').get(p.captureId).payload,null);
  assert.ok(f.db.prepare('SELECT length(payload) n FROM capture_parts WHERE capture=(SELECT id FROM captures WHERE capture_key=?)').get(staging.captureId).n>0);
  assert.equal((await f.app.ingestion.ingest(p)).duplicate,true);
  await assert.rejects(f.app.ingestion.ingest({...p,gameTime:'09:00:00'}),/重复消息/);
  assert.equal(subjectAt(f.db,a.subjectId).snapshot.data.health,80);
});

test('sample API distinguishes current sample, supplements, expanded history and disabled news',async t=>{
  const f=fixture(t,':memory:',{citizenSampling:'household-v1'}),server=createServer({db:f.db});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await server.writerShutdown;});
  const scanId=randomUUID(),a=f.object(1,'citizen',{health:80},100,{selected:true,scanId,probability:.1}),b=f.object(2,'citizen',{health:70},100,{selected:false,reason:'manual'});
  const base=`http://127.0.0.1:${server.address().port}/api/v1/cities/${f.binding.cityKey}/timelines/${f.binding.timelineId}`;
  const get=async resource=>(await fetch(`${base}/${resource}`)).json();
  f.app.ingestion.ingest(f.payload([b]));
  assert.equal((await get('citizens')).items.length,0);
  assert.equal((await get('citizens?scope=all')).items.length,1);
  assert.equal((await get('rankings/citizen-health')).items.length,0);
  f.app.ingestion.ingest(f.payload([a,b],100,{scanId,incremental:true,domain:'household_sample',processed:2,total:2,scanComplete:true}));
  const sample=await get('citizens');assert.equal(sample.items.length,1);assert.equal(sample.quality.scope,'sample_households');
  assert.equal(sample.quality.detailedCitizens,1);
  assert.equal((await get('citizens?scope=all')).items.length,2);
  await f.app.ingestion.ingest(f.payload([{...b,observedFrame:200,sampling:{selected:true,scanId,probability:.1}}],200,{scanId,incremental:true,domain:'household_sample',processed:3,total:3,scanComplete:true}));
  assert.equal((await get('citizens?asOfFrame=100')).items.length,1);
  assert.equal((await get('citizens')).items.length,2);
  const history=await get(`subjects/${a.subjectId}/history`);assert.equal(history.items[0].snapshot.data.health,80);assert.equal(history.items[0].snapshot.stateRef,undefined);
  const news=await get('news');assert.equal(news.items.length,0);assert.equal(news.quality.availability,'unsupported');
});

test('mixed envelopes retain chirps without putting retired events into raw capture storage',t=>{
  const f=fixture(t),fire={sourceEventId:'fire',sourceKind:'game_event',eventType:'fire',detectedFrame:100};
  const chirp={sourceEventId:'chirp',sourceKind:'game_chirp',detectedFrame:100,rawText:'你好',textStatus:'resolved'};
  const p={...f.payload([]),kind:'events',events:[fire,chirp]};f.app.ingestion.ingest(p);
  const raw=JSON.parse(readRawPart(f.db,p.captureId,0));
  assert.deepEqual(raw.events,[chirp]);assert.equal(f.app.ingestion.ingest(p).duplicate,true);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM sqlite_schema WHERE name='city_events'").get().n,0);
});

test('independent lease counts support building rental rankings and survive later geometry samples',t=>{
  const f=fixture(t,':memory:',{citizenSampling:'household-v1'}),building=f.object(1,'building',{rent:40,tenancyComplete:true});
  f.app.ingestion.ingest({...f.payload([building]),kind:'building'});
  f.app.ingestion.ingest({...f.payload([{...building,observedFrame:200,data:{landValue:50,tenancyComplete:false}}],200),kind:'building'});
  const board=f.app.analytics.ranking(f.binding.timelineId,'building-rent'),land=f.app.analytics.landValues(f.binding.timelineId);
  assert.equal(board.items[0].value,40);assert.equal(land.items[0].rentMean,40);assert.equal(land.items[0].landValueMean,50);
});

test('sample percent must be an integer between 1 and 100',()=>{
  assert.throws(()=>validateSettings({collector:{buildingSamplePercent:101}}),/抽样/);
  assert.throws(()=>validateSettings({collector:{singleHomeSamplePercent:1.5}}),/抽样/);
  assert.equal(validateSettings().collector.buildingSamplePercent,2);
});

test('legacy archive moves the complete original and creates an empty configured working database',()=>{
  const folder=tempDirectory('legacy-archive');
  const filename=path.join(folder,'skyline.db'),old=legacyDatabase(filename);
  old.prepare("INSERT INTO app_settings VALUES('config',?)").run(JSON.stringify({collector:{cityIntervalGameHours:2}}));
  old.prepare("INSERT INTO database_archives VALUES('prior','回收站/older/skyline.db','2026','{}')").run();old.close();fs.mkdirSync(path.join(folder,'archive','captures'),{recursive:true});fs.writeFileSync(path.join(folder,'archive','captures','proof.txt'),'retained');
  const preview=archiveDatabase(filename);assert.equal(preview.apply,false);assert.ok(fs.existsSync(filename));
  assert.throws(()=>archiveDatabase(filename,{apply:true}),/退出/);
  const result=archiveDatabase(filename,{apply:true,offlineConfirmed:true});assert.ok(fs.existsSync(result.archive));assert.ok(fs.existsSync(filename));
  assert.throws(()=>archiveDatabase(filename),/重复归档/);
  const archive=new DatabaseSync(result.archive,{readOnly:true}),current=new DatabaseSync(filename,{readOnly:true});
  try {
    assert.equal(archive.prepare('SELECT current_name FROM cities').get().current_name,'历史测试');
    assert.equal(current.prepare('SELECT COUNT(*) n FROM city_saves').get().n,0);
    assert.equal(JSON.parse(current.prepare('SELECT value_json FROM app_settings').get().value_json).collector.cityIntervalGameHours,2);
    assert.equal(current.prepare('SELECT COUNT(*) n FROM database_archives').get().n,2);
    assert.equal(current.prepare('SELECT version FROM schema_migrations').get().version,6);
    assert.equal(fs.readFileSync(path.join(result.directory,'archive','captures','proof.txt'),'utf8'),'retained');
  }finally{archive.close();current.close();}
});
