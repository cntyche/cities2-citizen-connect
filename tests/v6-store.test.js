import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../backend/db.js';
import { createV1 } from '../backend/routes/v1.js';
import { subjectAt,subjectsAt,metricRows,metricApi,history,withSubjectReadScope } from '../backend/store/read.js';
import { buildContext,contextFacts } from '../backend/services/context.js';
import { archiveParts,readRawPart } from '../backend/store/raw-archive.js';
import { archiveDatabase } from '../tools/archive-database.mjs';
import { recordRuntime,runtimeRetentionCandidates } from '../backend/store/runtime.js';
import { validateSettings } from '../backend/config.js';
import { createServer } from '../backend/server.js';
import { legacyDatabase,tempDirectory } from './fixtures.js';
import { createIdentity } from '../backend/services/identity.js';
import { createIngestion } from '../backend/services/ingestion.js';

function fixture(t,{file=':memory:',capabilities={}}={}){
  const db=openDatabase(file);
  // Packer crash injection is a store-level test owning its connection. Real
  // file HTTP/RPC behavior is independently covered by phase4-writer.test.js.
  const identity=file===':memory:'?null:createIdentity(db,()=>validateSettings());
  const app=identity?{identity,ingestion:createIngestion(db,identity,()=>{}),stop:()=>{}}:createV1(db);
  const sessionId=randomUUID(),binding=app.identity.hello({sessionId,supportedSchemas:[3,4],capabilities,worldLoaded:true});
  t.after(async()=>{await app.stop();db.close();});
  const object=(index,kind='building',data={},frame=100)=>({subjectId:`${sessionId}:${index}:1`,entityRef:{sessionId,index,version:1},kind,name:{displayName:`地点${index}`},observedFrame:frame,relationsComplete:true,data});
  const payload=(objects=[],frame=100,extra={})=>({schemaVersion:3,...binding,sessionId,messageId:randomUUID(),captureId:randomUUID(),kind:'building',partCount:1,partIndex:0,gameDate:'2037-01-01',gameTime:'08:00:00',collectedAtUtc:new Date().toISOString(),frameStart:0,frameEnd:frame,objects,relations:[],metrics:[],quality:{},...extra});
  return{db,app,sessionId,binding,object,payload,put:(data,frame)=>{const o=object(1,'building',data,frame);app.ingestion.ingest(payload([o],frame));return o.subjectId;}};
}
const count=(db,table)=>db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n;
const at=(f,key,frame)=>subjectAt(f.db,key,frame,f.binding.timelineId);

test('v6 intervals confirm identical static content and A-B-A reuses immutable states',t=>{const f=fixture(t),key=f.put({zone:'A'},100);f.put({zone:'A'},300);assert.equal(count(f.db,'observations'),1);assert.equal(f.db.prepare('SELECT confirmations FROM observations').get().confirmations,2);assert.equal(at(f,key,200).observedFrame,100);f.put({zone:'B'},400);f.put({zone:'A'},500);assert.equal(count(f.db,'states'),2);assert.equal(count(f.db,'observations'),3);for(const[frame,zone]of[[100,'A'],[399,'A'],[400,'B'],[499,'B'],[500,'A']]){assert.equal(at(f,key,frame).snapshot.data.zone,zone);assert.ok(at(f,key,frame).observedFrame<=frame);}assert.equal(at(f,key,99),null);});
for(const [label,initial,late,expected]of[
  ['earlier than all',[['A',100],['A',300]],['B',50],[[50,'B'],[99,'B'],[100,'A'],[250,'A']]],
  ['same earlier interval',[['A',100],['A',300],['B',500]],['A',200],[[200,'A'],[400,'A'],[500,'B']]],
  ['between intervals',[['A',100],['A',150],['B',300]],['C',200],[[150,'A'],[200,'C'],[299,'C'],[300,'B']]],
  ['splits different interval',[['A',100],['A',300]],['B',200],[[199,'A'],[200,'B'],[299,'B'],[300,'A']]]
])test(`v6 late observation ${label} never reports future state or frame`,t=>{const f=fixture(t);let key;for(const[value,frame]of initial)key=f.put({zone:value},frame);f.put({zone:late[0]},late[1]);for(const[frame,value]of expected){const row=at(f,key,frame);assert.equal(row.snapshot.data.zone,value,`frame ${frame}`);assert.ok(row.observedFrame<=frame);}assert.equal(at(f,key,49),null);});

test('dynamic values, known conditions, unknown fallback and all-null fields preserve compact states',t=>{const f=fixture(t),key=f.put({rent:10,tenantCount:1,conditions:['on_fire','abandoned']},100);f.put({rent:20,tenantCount:2,conditions:['flooded']},200);assert.equal(count(f.db,'states'),1);assert.equal(at(f,key,100).snapshot.data.rent,10);assert.equal(at(f,key,200).snapshot.data.issueCount,1);assert.deepEqual(at(f,key,100).snapshot.data.conditions,['on_fire','abandoned']);f.put({rent:20,conditions:['unknown_condition']},300);assert.deepEqual(at(f,key,300).snapshot.data.conditions,['unknown_condition']);const staticRows=f.db.prepare('SELECT data_json FROM states').all();assert.ok(staticRows.every(row=>!Object.hasOwn(JSON.parse(row.data_json).data,'rent')));const road=f.object(2,'road',{landValue:null,trafficRaw:null,trafficSegmentCount:null});f.app.ingestion.ingest(f.payload([road]));assert.equal(count(f.db,'road_values'),0);});

test('SQLite numeric affinity coercion is measured and rent strings remain TEXT without changing API type',t=>{const f=fixture(t);f.db.exec('CREATE TEMP TABLE affinity_probe(n INTEGER,t TEXT,b BLOB)');for(const text of ['9007199254740993','9223372036854775807','18446744073709551617'])f.db.prepare('INSERT INTO affinity_probe VALUES(?,?,?)').run(text,text,text);const probes=f.db.prepare('SELECT typeof(n) n_type,typeof(t) t_type,typeof(b) b_type,CAST(n AS TEXT) converted,t,b FROM affinity_probe').all();assert.equal(probes[0].n_type,'integer');assert.equal(probes[2].n_type,'real');assert.equal(probes[2].converted==='18446744073709551617',false);for(const row of probes){assert.equal(row.t_type,'text');assert.equal(row.b_type,'text');assert.equal(row.t,row.b);}for(const[frame,value]of[[100,'9007199254740993'],[200,'9223372036854775807'],[300,'18446744073709551617'],[400,0],[500,12.5]]){const key=f.put({rent:value},frame);assert.equal(at(f,key,frame).snapshot.data.rent,value);const row=f.db.prepare('SELECT rent,typeof(rent) storage_type FROM tenancy_values WHERE frame=?').get(frame);assert.equal(row.rent,value);assert.equal(row.storage_type,typeof value==='string'?'text':'real');}});

test('sampling population, target and probability changes reuse state and restore metadata at historical frames',t=>{const f=fixture(t,{capabilities:{citizenSampling:'household-v1'}}),object=f.object(1,'citizen',{health:80});for(const[frame,scanId,probability,population,target]of[[100,'scan1',.1,100,10],[200,'scan2',.2,200,40]]){const sampled={...object,observedFrame:frame,sampling:{selected:true,policy:'household-v1',scanId,probability,population,target}};f.app.ingestion.ingest(f.payload([sampled],frame,{quality:{domain:'household_sample',incremental:true,scanId,processed:1,total:1,scanComplete:true}}));}assert.equal(count(f.db,'states'),1);assert.equal(count(f.db,'observations'),1);assert.deepEqual(at(f,object.subjectId,150).snapshot.sampling,{policy:'household-v1',selected:true,probability:.1,population:100,target:10});assert.equal(at(f,object.subjectId,250).snapshot.sampling.probability,.2);assert.equal(at(f,object.subjectId,99),null);const state=JSON.parse(f.db.prepare('SELECT data_json FROM states').get().data_json);for(const key of ['scanId','population','target','probability'])assert.equal(state.sampling[key],undefined);});

test('skeletons do not overwrite detailed values, names, relations or historical identity',t=>{const f=fixture(t),home=f.object(1),citizen=f.object(2,'citizen',{health:80});f.app.ingestion.ingest(f.payload([home,citizen],100,{relations:[{fromSubjectId:citizen.subjectId,toSubjectId:home.subjectId,relationType:'lives_at'}]}));const before=count(f.db,'observations');f.app.ingestion.ingest(f.payload([{...citizen,name:{displayName:'骨架'},observedFrame:200,data:{},quality:{reason:'related_identity'}}],200));assert.equal(count(f.db,'observations'),before);assert.equal(at(f,citizen.subjectId,200).nameAtCapture,'地点2');assert.equal(at(f,citizen.subjectId,200).snapshot.data.health,80);assert.equal(at(f,citizen.subjectId,200).relations.length,1);f.app.ingestion.ingest(f.payload([{...home,name:{displayName:'新名'},observedFrame:300}],300));assert.equal(at(f,home.subjectId,200).nameAtCapture,'地点1');});

test('subject key/scope validation rolls back and both metric evidence forms are reconstructable',t=>{const f=fixture(t),object=f.object(1,'citizen',{health:80}),bad=f.payload([{...object,subjectId:'wrong'}]);assert.throws(()=>f.app.ingestion.ingest(bad),error=>error.status===422);assert.equal(count(f.db,'captures'),0);const p=f.payload([object],100,{kind:'city'}),metric=(metricKey,evidenceId)=>({metricKey,parameter:'',value:20,rawValue:20,unit:'raw',period:'current',semantic:'point',availability:'available',evidenceId,observedAt:{frame:100}});p.metrics=[metric('population',`${p.captureId}:population:`),metric('money','custom-evidence')];f.app.ingestion.ingest(p);const rows=metricRows(f.db,f.binding.timelineId);assert.equal(rows.find(row=>row.metric_key==='population').evidence_id,`${p.captureId}:population:`);assert.equal(f.db.prepare('SELECT evidence FROM metric_values mv JOIN metric_series ms ON ms.id=mv.series WHERE ms.metric_key=?').get('population').evidence,null);const context=buildContext(f.db,{timelineId:f.binding.timelineId,sourceEventId:'event',senderId:object.subjectId,frame:100});assert.equal(contextFacts(f.db,context.id).find(row=>row.field==='money').value,20);assert.ok(JSON.parse(f.db.prepare('SELECT facts_json FROM context_bundles WHERE id=?').get(context.id).facts_json).some(row=>row.valueRef?.kind==='metric'));const invalid=structuredClone(p);invalid.messageId=randomUUID();invalid.captureId=randomUUID();invalid.metrics[0].scopeId='other-city';assert.throws(()=>f.app.ingestion.ingest(invalid),error=>error.status===422);});

test('raw archive recovers after archive commit, restores original bytes, and hot idempotency never opens cold storage',async t=>{
  const dir=tempDirectory('archive-recovery'),f=fixture(t,{file:path.join(dir,'work.db')}),object=f.object(1),p=f.payload([object]);await f.app.ingestion.ingest(p);
  const staging=f.payload([object],100,{partCount:2});await f.app.ingestion.ingest(staging);const original=readRawPart(f.db,p.captureId,0);
  assert.throws(()=>archiveParts(f.db,{before:'2999',afterArchiveCommit(){throw new Error('interrupted');}}),/interrupted/);
  assert.ok(f.db.prepare('SELECT payload FROM capture_parts p JOIN captures c ON c.id=p.capture WHERE c.capture_key=?').get(p.captureId).payload);
  const rawFile=path.join(dir,'raw-archive.db'),cold=new DatabaseSync(rawFile,{readOnly:true});assert.equal(count(cold,'packs'),1);cold.close();
  const result=archiveParts(f.db,{before:'2999'});assert.equal(result.packs,0);assert.equal(result.parts,1);assert.deepEqual(readRawPart(f.db,p.captureId,0),original);
  assert.ok(f.db.prepare('SELECT payload FROM capture_parts p JOIN captures c ON c.id=p.capture WHERE c.capture_key=?').get(staging.captureId).payload);
  const retired=path.join(dir,'回收站');fs.mkdirSync(retired);fs.renameSync(rawFile,path.join(retired,'raw-archive.db'));
  assert.equal((await f.app.ingestion.ingest(p)).duplicate,true);assert.throws(()=>f.app.ingestion.ingest({...p,gameTime:'09:00:00'}),error=>error.status===409);assert.equal(fs.existsSync(rawFile),false);
});

test('legacy refusal precedes all database writes and archive moving failure rolls back each file',()=>{const dir=tempDirectory('legacy-refusal'),file=path.join(dir,'old.db'),old=legacyDatabase(file);old.close();const before=fs.readFileSync(file),mtime=fs.statSync(file).mtimeMs;assert.throws(()=>openDatabase(file),/node tools\/archive-database.mjs/);assert.deepEqual(fs.readFileSync(file),before);assert.equal(fs.statSync(file).mtimeMs,mtime);fs.mkdirSync(path.join(dir,'archive'));fs.writeFileSync(path.join(dir,'archive','proof'),'old cold data');const preview=archiveDatabase(file);assert.equal(preview.apply,false);let moves=0;assert.throws(()=>archiveDatabase(file,{apply:true,offlineConfirmed:true,moveFile(from,to){if(++moves===2)throw new Error('move fault');fs.renameSync(from,to);}}),/move fault/);assert.deepEqual(fs.readFileSync(file),before);assert.equal(fs.readFileSync(path.join(dir,'archive','proof'),'utf8'),'old cold data');});

test('v4 tenancy builds a named skeleton, stores independent complete rent and matches equivalent v3 values',t=>{const f=fixture(t,{capabilities:{citizenSampling:'household-v1'}}),b=f.object(1),p=f.payload([],100,{schemaVersion:4,tenancy:[{subjectId:b.subjectId,entityRef:b.entityRef,name:b.name,observedFrame:100,scanStartFrame:50,tenantCount:4,renterCount:4,households:3,rent:100,complete:true}]});f.app.ingestion.ingest(p);assert.equal(at(f,b.subjectId,100).nameAtCapture,b.name.displayName);assert.equal(at(f,b.subjectId,100).snapshot.data.rent,100);assert.equal(f.app.analytics.ranking(f.binding.timelineId,'building-rent').items[0].value,100);const next=f.object(2,'building',{rent:999,tenancyComplete:false});f.app.ingestion.ingest(f.payload([next]));assert.equal(f.app.analytics.ranking(f.binding.timelineId,'building-rent').items.length,1);assert.equal(f.app.analytics.landValues(f.binding.timelineId).items[0].rentMean,100);});

test('daily open updates keep one row, closure adds one version, changed late input adds another and stable forecasts reuse run',async t=>{const f=fixture(t),city=(frame,value,date='2037-01-01')=>f.payload([],frame,{kind:'city',gameDate:date,gameTime:`${String(Math.floor(frame/100)).padStart(2,'0')}:00:00`,metrics:[{metricKey:'population',value,rawValue:value,parameter:'',unit:'citizens',period:'current',semantic:'point',availability:'available',evidenceId:randomUUID(),observedAt:{frame}}]});for(const [frame,value]of[[100,10],[200,20],[300,30]]){f.app.ingestion.ingest(city(frame,value));f.app.analytics.summarize(f.binding.timelineId,'2037-01-01');}assert.equal(count(f.db,'reports'),1);assert.equal(count(f.db,'daily_aggregates'),1);f.app.ingestion.ingest(city(400,40,'2037-01-02'));f.app.analytics.summarize(f.binding.timelineId,'2037-01-01');assert.equal(count(f.db,'reports'),2);f.app.ingestion.ingest(city(250,80));f.app.analytics.summarize(f.binding.timelineId,'2037-01-01');assert.equal(count(f.db,'reports'),3);assert.equal(JSON.stringify(f.db.prepare('SELECT metrics_json FROM daily_aggregates').all()).includes('evidenceIds'),false);const a=await f.app.analytics.runForecast(f.binding.timelineId),b=await f.app.analytics.runForecast(f.binding.timelineId);assert.equal(a.runId,b.runId);assert.equal(count(f.db,'forecast_runs'),1);});

test('config normalizes retired keys and real 64 cap; diagnostics candidates are bounded and never purge collection history',t=>{const f=fixture(t),base=validateSettings();base.collector.maxActiveNames=10;const config=validateSettings({collector:{districtIntervalGameHours:2,nameRefreshRealSeconds:10,slowReadThresholdMs:2,maxActiveNames:20,maxEntitiesPerSlice:100,enabled:false},storage:{runtimeRetentionDays:0}},base);assert.equal(config.collector.maxEntitiesPerSlice,64);assert.equal(config.collector.enabled,false);for(const key of ['districtIntervalGameHours','nameRefreshRealSeconds','slowReadThresholdMs','maxActiveNames'])assert.equal(config.collector[key],undefined);assert.equal(runtimeRetentionCandidates(f.db,{days:0}).enabled,false);assert.throws(()=>validateSettings({storage:{runtimeRetentionDays:1.5}}),/保留|storage/);const session=f.app.identity.session(f.sessionId);for(let i=0;i<10;i++)recordRuntime(f.db,session.id,'2026-12-01T00:00:00Z',{frames:1,enabled:true});recordRuntime(f.db,session.id,'2026-12-04T00:00:00Z',{frames:1});f.put({rent:10},100);const candidate=runtimeRetentionCandidates(f.db,{days:1,nowMs:Date.parse('2026-12-05T00:00:00Z'),limit:3});assert.equal(candidate.items.length,3);assert.equal(candidate.policy,'preview-only');assert.equal(count(f.db,'runtime_samples'),11);assert.equal(count(f.db,'observations'),1);});

test('history uses the union of value frames and interval starts, pages without duplicates and isolates timelines',t=>{
  const f=fixture(t),key=f.put({zone:'A',rent:10},100);f.put({zone:'A',rent:20},200);f.put({zone:'B',rent:30},300);f.put({zone:'B',rent:30},400);
  const rows=history(f.db,key,f.binding.timelineId,999,2,'');assert.deepEqual(rows.map(r=>r.observed_frame),[400,300,200]);assert.equal(rows[2].snapshot.data.rent,20);
  const cursor=Buffer.from(JSON.stringify({frame:300,seq:300})).toString('base64url');assert.deepEqual(history(f.db,key,f.binding.timelineId,999,2,cursor).map(r=>r.observed_frame),[200,100]);
  assert.deepEqual(history(f.db,key,'other-timeline',999,20,''),[]);assert.equal(subjectAt(f.db,key,999,'other-timeline'),null);assert.throws(()=>history(f.db,key,f.binding.timelineId,999,2,'broken'),/游标/);
  assert.equal(at(f,key,350).observedFrame,300);assert.equal(at(f,key,350).snapshot.data.rent,30);
  const district=f.object(9,'district',{position:{x:0,z:0}},100);f.app.ingestion.ingest(f.payload([{...district,quality:{reason:'related_identity'}}]));f.app.ingestion.ingest(f.payload([district]));
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM observations o JOIN subjects s ON s.id=o.subject WHERE s.subject_key=?').get(district.subjectId).n,2);assert.equal(history(f.db,district.subjectId,f.binding.timelineId,999,20,'').length,1);
});

test('batched history preserves late A-B-A, independent rent precision, names and complete pagination',t=>{
  const f=fixture(t),home=f.object(9,'district',{label:'旧区'},50);f.app.ingestion.ingest(f.payload([home],50));
  const put=(frame,zone,name,rent,tenantCount)=>{const o={...f.object(1,'building',{zone,tenantCount,...(rent===undefined?{}:{rent})},frame),name:{displayName:name,address:`地址${frame}`}};f.app.ingestion.ingest(f.payload([o],frame,{relations:[{fromSubjectId:o.subjectId,toSubjectId:home.subjectId,relationType:'located_in'}]}));return o.subjectId;};
  const key=put(100,'A','旧名','18446744073709551617',1);
  put(300,'A','旧名',undefined,3);put(200,'B','迟到名称',20,2);put(400,'B','新名',undefined,4);put(500,'A','最终名称',50,5);
  const all=history(f.db,key,f.binding.timelineId,999,50,'');
  assert.deepEqual(all.map(row=>row.sequence),[500,400,300,200,100]);
  assert.deepEqual(all.map(row=>row.snapshot.data.zone),['A','B','A','B','A']);
  assert.equal(all.at(-1).snapshot.data.rent,'18446744073709551617');
  assert.equal(all.find(row=>row.sequence===300).snapshot.data.rent,20);
  assert.equal(all.find(row=>row.sequence===300).snapshot.name.address,'地址300');
  assert.equal(all.find(row=>row.sequence===200).snapshot.name.address,'地址100');
  for(const row of all){assert.deepEqual(row.snapshot,at(f,key,row.sequence).snapshot);assert.ok(row.snapshot.observedFrame<=row.sequence);}
  const pages=[];let cursor='';
  for(;;){const rows=history(f.db,key,f.binding.timelineId,999,2,cursor),page=rows.slice(0,2);pages.push(...page);if(rows.length<=2)break;cursor=Buffer.from(JSON.stringify({frame:page.at(-1).sequence,seq:page.at(-1).sequence})).toString('base64url');}
  assert.deepEqual(pages,all);
  assert.deepEqual(history(f.db,key,f.binding.timelineId,250,50,''),all.filter(row=>row.sequence<=250));
  assert.deepEqual(history(f.db,key,'other',999,50,''),[]);
});

test('batched history keeps sampling at each frame and skeleton/detail identity without future metadata',t=>{
  const f=fixture(t,{capabilities:{citizenSampling:'household-v1'}}),citizen=f.object(1,'citizen',{health:50},100);
  f.app.ingestion.ingest(f.payload([{...citizen,data:{},quality:{reason:'related_identity'}}],100));
  for(const[frame,health,probability,population,target]of[[100,50,.1,100,10],[300,70,.3,300,90],[200,60,.2,200,40]]){
    const scanId=`history-${frame}`,o={...citizen,observedFrame:frame,data:{health},sampling:{selected:true,policy:'household-v1',scanId,probability,population,target}};
    f.app.ingestion.ingest(f.payload([o],frame,{quality:{domain:'household_sample',incremental:true,scanId,processed:1,total:1,scanComplete:true}}));
  }
  const rows=history(f.db,citizen.subjectId,f.binding.timelineId,999,50,'');
  assert.deepEqual(rows.map(row=>row.sequence),[300,200,100]);
  assert.deepEqual(rows.map(row=>row.snapshot.sampling.probability),[.3,.2,.1]);
  assert.deepEqual(rows.map(row=>row.snapshot.sampling.population),[300,200,100]);
  assert.deepEqual(rows.map(row=>row.snapshot.sampling.target),[90,40,10]);
  for(const row of rows){assert.deepEqual(row.snapshot,at(f,citizen.subjectId,row.sequence).snapshot);assert.equal(row.snapshot.quality,undefined);assert.equal(row.snapshot.sampling.scanId,undefined);}
});

test('content read scope isolates timeline/frame and cannot retain observations after a unit or failure',t=>{
  const f=fixture(t),key=f.put({rent:10},100);
  withSubjectReadScope(f.db,()=>{
    assert.equal(at(f,key,100).snapshot.data.rent,10);
    assert.equal(subjectAt(f.db,key,100,'other-timeline'),null);
    assert.equal(at(f,key,99),null);
  });
  f.put({rent:20},100);
  assert.throws(()=>withSubjectReadScope(f.db,()=>{assert.equal(at(f,key,100).snapshot.data.rent,20);throw new Error('post aborted');}),/post aborted/);
  f.put({rent:30},100);
  withSubjectReadScope(f.db,()=>assert.equal(at(f,key,100).snapshot.data.rent,30));
  assert.equal(history(f.db,key,f.binding.timelineId,100,50,'')[0].snapshot.data.rent,30);
});

test('metric storage omits exactly reconstructable raw values, preserves precision and rejects ambiguous evidence',t=>{
  const f=fixture(t),make=(raw,value,extra={})=>{const p=f.payload([],100,{kind:'city'});p.metrics=[{metricKey:'money',parameter:'',rawValue:raw,value,availability:'available',period:'current',unit:'raw',semantic:'point',evidenceId:`${p.captureId}:money:`,observedAt:{frame:100},...extra}];return p;};
  const numeric=make(20,20);f.app.ingestion.ingest(numeric);assert.equal(f.db.prepare('SELECT raw FROM metric_values').get().raw,null);assert.equal(metricRows(f.db,f.binding.timelineId)[0].raw_value,'20');assert.equal(metricApi(metricRows(f.db,f.binding.timelineId)[0]).rawValue,20);
  const exact='1.234567890123456789',decimal=make(exact,null,{evidenceId:'decimal-evidence'});f.app.ingestion.ingest(decimal);const stored=f.db.prepare('SELECT value,raw FROM metric_values WHERE evidence=?').get('decimal-evidence');assert.equal(stored.value,null);assert.equal(stored.raw,exact);
  const duplicated=make(30,30,{evidenceId:'decimal-evidence'});assert.throws(()=>f.app.ingestion.ingest(duplicated),error=>error.status===422);assert.equal(count(f.db,'captures'),2);
  const duplicatePair=make(10,10);duplicatePair.metrics.push({...duplicatePair.metrics[0],evidenceId:'another-evidence'});assert.throws(()=>f.app.ingestion.ingest(duplicatePair),/重复/);
});

test('v4 rent precision, existing subject kind and globally reused scan keys are validated atomically',t=>{
  const f=fixture(t),citizen=f.object(1,'citizen',{health:80});f.app.ingestion.ingest(f.payload([citizen]));
  const tenancy={subjectId:citizen.subjectId,entityRef:citizen.entityRef,observedFrame:100,rent:10,complete:true};assert.throws(()=>f.app.ingestion.ingest(f.payload([],100,{schemaVersion:4,tenancy:[tenancy]})),error=>error.status===409);assert.equal(count(f.db,'tenancy_values'),0);
  assert.throws(()=>f.app.ingestion.ingest(f.payload([],100,{schemaVersion:4,tenancy:[{...tenancy,rent:9007199254740992}]})),/大整数/);
  const building=f.object(2);f.app.ingestion.ingest(f.payload([building],100,{quality:{domain:'building',scanId:'shared-scan',processed:1,total:1,scanComplete:true}}));
  assert.throws(()=>f.app.ingestion.ingest(f.payload([building],200,{quality:{domain:'tenancy',scanId:'shared-scan',processed:1,total:1,scanComplete:true}})),error=>error.status===409);
  assert.equal(count(f.db,'captures'),2);assert.equal(f.db.prepare('SELECT domain FROM scans').get().domain,'building');
});

test('diagnostic defaults retain history and the real-day cutoff is strict and bounded',t=>{
  const f=fixture(t),session=f.app.identity.session(f.sessionId);assert.equal(validateSettings().storage.runtimeRetentionDays,0);assert.equal(runtimeRetentionCandidates(f.db).policy,'retain');
  for(const measured of ['2026-12-03T23:59:59.999Z','2026-12-04T00:00:00.000Z','2026-12-04T00:00:00.001Z'])recordRuntime(f.db,session.id,measured,{frames:1});
  const result=runtimeRetentionCandidates(f.db,{days:1,nowMs:Date.parse('2026-12-05T00:00:00Z'),limit:10000});assert.equal(result.items.length,1);assert.equal(result.items[0].measured_at,'2026-12-03T23:59:59.999Z');assert.equal(count(f.db,'runtime_samples'),3);
});

test('equivalent v3 rental objects and v4 tenancy rows reconstruct exactly the same tenancy data',t=>{
  const v3=fixture(t),v4=fixture(t),object=v3.object(1,'building',{period:'unknown',unit:'game_raw',tenantCount:4,renterCount:4,residentialHouseholdCount:3,rent:'18446744073709551617',tenancyComplete:true,tenantsObservedFrame:100,tenantsScanStartFrame:50});
  v3.app.ingestion.ingest(v3.payload([object]));const b=v4.object(1);v4.app.ingestion.ingest(v4.payload([],100,{schemaVersion:4,tenancy:[{subjectId:b.subjectId,entityRef:b.entityRef,name:b.name,observedFrame:100,scanStartFrame:50,tenantCount:4,renterCount:4,households:3,rent:'18446744073709551617',complete:true}]}));
  assert.deepEqual(at(v3,object.subjectId,100).snapshot.data,at(v4,b.subjectId,100).snapshot.data);assert.equal(at(v4,b.subjectId,99),null);
});

test('settings HTTP roundtrip normalizes persisted legacy keys, caps 64 and preserves collector boolean',async t=>{
  for(const value of [.5,2.5])assert.throws(()=>validateSettings({collector:{maxEntitiesPerSlice:value}}),/整数/);
  const db=openDatabase(':memory:');db.prepare("INSERT INTO app_settings VALUES('config',?)").run(JSON.stringify({collector:{maxEntitiesPerSlice:128,maxActiveNames:100,enabled:false,districtIntervalGameHours:5}}));
  const server=createServer({db});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(async()=>{await new Promise(resolve=>server.close(resolve));db.close();});const url=`http://127.0.0.1:${server.address().port}/api/v1/settings`;
  const first=await(await fetch(url)).json();assert.equal(first.data.collector.maxEntitiesPerSlice,64);assert.equal(first.data.collector.enabled,false);assert.equal(first.data.collector.maxActiveNames,undefined);
  const response=await fetch(url,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({collector:{maxEntitiesPerSlice:512,nameRefreshRealSeconds:10,slowReadThresholdMs:1,enabled:true}})});assert.equal(response.status,200);const last=await(await fetch(url)).json();assert.equal(last.data.collector.maxEntitiesPerSlice,64);assert.equal(last.data.collector.enabled,true);for(const key of ['maxActiveNames','districtIntervalGameHours','nameRefreshRealSeconds','slowReadThresholdMs'])assert.equal(last.data.collector[key],undefined);
});

test('archive version checks reject newer collector data before moves and accept 0.4.1 fixtures',()=>{
  const dir=tempDirectory('archive-versions'),file=path.join(dir,'old.db'),old=legacyDatabase(file);old.prepare('UPDATE collector_sessions SET info_json=?').run(JSON.stringify({modVersion:'0.5.0'}));old.close();
  assert.throws(()=>archiveDatabase(file,{apply:true,offlineConfirmed:true}),/0\.4\.0.*0\.4\.1/);assert.equal(fs.existsSync(path.join(dir,'回收站')),false);
  const legacy=new DatabaseSync(file);legacy.prepare('UPDATE collector_sessions SET info_json=?').run(JSON.stringify({modVersion:'0.4.1'}));legacy.close();assert.equal(archiveDatabase(file).summary.sessions[0].version,'0.4.1');
});

test('content foreign keys keep contexts/posts valid and resolve comment authors through public string keys',t=>{
  const f=fixture(t),author=f.object(1,'citizen',{health:80});f.app.ingestion.ingest(f.payload([author]));
  const post=f.db.prepare('INSERT INTO posts VALUES(?,?,?,?,?,?,?,?,?,?,?,?)'),comment=f.db.prepare('INSERT INTO comments VALUES(?,?,?,?,?,?,?,?,?,?)');
  assert.throws(()=>post.run('post',f.binding.timelineId,'source',author.subjectId,'missing-context','game_chirp','2037-01-01',100,1,'body','skipped','{}'),/FOREIGN KEY/);
  f.db.prepare('INSERT INTO context_bundles VALUES(?,?,?,?,?,?)').run('context',f.binding.timelineId,'source',100,'[]','{}');post.run('post',f.binding.timelineId,'source',author.subjectId,'context','game_chirp','2037-01-01',100,1,'body','skipped','{}');
  assert.throws(()=>comment.run('bad-post','missing-post',author.subjectId,'context','seed','city_random','neutral','body','skipped','{}'),/FOREIGN KEY/);
  assert.throws(()=>comment.run('bad-author','post','missing-author','context','seed','city_random','neutral','body','skipped','{}'),/FOREIGN KEY/);
  comment.run('comment','post',author.subjectId,'context','seed','city_random','neutral','body','skipped','{}');assert.equal(count(f.db,'comments'),1);
});
