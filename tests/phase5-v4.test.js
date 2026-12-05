import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openDatabase } from '../backend/db.js';
import { createV1 } from '../backend/routes/v1.js';
import { subjectAt,history } from '../backend/store/read.js';
import { validateEnvelope } from '../backend/services/contracts.js';
import { normalizeGeometry } from '../backend/store/values.js';
import { validateSettings } from '../backend/config.js';
import { convertCapture,tenancyRow,tenancyObject,repage } from '../tools/bench/corpus-to-v4.mjs';

function fixture(t) {
  const db=openDatabase(':memory:'),app=createV1(db),sessionId=randomUUID(),binding=app.identity.hello({sessionId,supportedSchemas:[4],worldLoaded:true,capabilities:{schema:4,citizenSampling:'household-v1'}});
  t.after(async()=>{await app.stop();db.close();});
  const object=(index,kind='building',frame=100,data={})=>({subjectId:`${sessionId}:${index}:7`,entityRef:{sessionId,index,version:7},kind,name:{displayName:`地点${index}`},observedFrame:frame,relationsComplete:true,data});
  const payload=(extra={})=>({schemaVersion:4,...binding,sessionId,messageId:randomUUID(),captureId:randomUUID(),kind:'building',partCount:1,partIndex:0,gameDate:'2037-01-01',gameTime:'08:00:00',collectedAtUtc:'2026-12-05T00:00:00.000Z',frameStart:0,frameEnd:300,objects:[],relations:[],metrics:[],quality:{},...extra});
  const row=(index,frame=100,rent='18446744073709551617')=>{const b=object(index);return {subjectId:b.subjectId,entityRef:b.entityRef,name:b.name,observedFrame:frame,scanStartFrame:20,tenantCount:4,renterCount:4,households:3,rent,complete:true};};
  return{db,app,sessionId,binding,object,payload,row,at:(id,frame=300)=>subjectAt(db,id,frame,binding.timelineId)};
}

test('v4 strict tenancy identity/name/frames/counts and finite precise rent reject before any write',t=>{
  const f=fixture(t),base=f.row(1),invalid=[
    {...base,subjectId:'wrong'}, {...base,subjectId:'bad!'}, {...base,entityRef:{...base.entityRef,sessionId:'another'}}, {...base,entityRef:{...base.entityRef,index:1.5}},
    {...base,name:'text'}, {...base,name:{displayName:'x'.repeat(1001)}}, {...base,observedFrame:301}, {...base,scanStartFrame:101}, {...base,scanStartFrame:-1},
    {...base,tenantCount:1.5}, {...base,renterCount:-1}, {...base,households:5}, {...base,complete:1}, {...base,rent:Infinity}, {...base,rent:9007199254740992}, {...base,rent:'1e20'}, {...base,rent:'NaN'},
  ];
  for(const row of invalid)assert.throws(()=>f.app.ingestion.ingest(f.payload({tenancy:[row]})),error=>error.status===422);
  assert.throws(()=>f.app.ingestion.ingest(f.payload({tenancy:[base,base]})),/重复/);
  assert.throws(()=>f.app.ingestion.ingest(f.payload({schemaVersion:3,tenancy:[base]})),/v4/);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM captures').get().n,0);
});

test('v4 multipart tenancy remains staging until all parts, retries conflict exactly and late values keep precision/relations',t=>{
  const f=fixture(t),building=f.object(1),household=f.object(2,'household',100,{rent:10,propertyId:building.subjectId}),citizen=f.object(3,'citizen',100,{homeBuildingId:building.subjectId,householdId:household.subjectId});
  f.app.ingestion.ingest(f.payload({objects:[building,household,citizen],relations:[{fromSubjectId:household.subjectId,toSubjectId:building.subjectId,relationType:'rents',observedFrame:100},{fromSubjectId:citizen.subjectId,toSubjectId:building.subjectId,relationType:'lives_at',observedFrame:100},{fromSubjectId:citizen.subjectId,toSubjectId:household.subjectId,relationType:'household_member',observedFrame:100}]}));
  const first=f.payload({partCount:2,tenancy:[f.row(1,200)],quality:{domain:'tenancy',scanId:'v4-pages',processed:1,total:2,scanComplete:false}}),last=f.payload({captureId:first.captureId,partCount:2,partIndex:1,tenancy:[f.row(4,300,0)],quality:{domain:'tenancy',scanId:'v4-pages',processed:2,total:2,scanComplete:true}});
  assert.equal(f.app.ingestion.ingest(last).captureStatus,'staging');assert.equal(f.at(f.row(4).subjectId),null);
  assert.equal(f.app.ingestion.ingest(first).captureStatus,'complete');assert.equal(f.app.ingestion.ingest(last).duplicate,true);
  assert.throws(()=>f.app.ingestion.ingest({...last,tenancy:[{...last.tenancy[0],rent:1}]}),error=>error.status===409);
  assert.equal(f.at(building.subjectId).snapshot.data.rent,'18446744073709551617');assert.equal(f.at(f.row(4).subjectId).snapshot.data.rent,0);
  assert.equal(f.at(citizen.subjectId).relations.length,2);assert.equal(f.at(household.subjectId).relations[0].to_id,building.subjectId);
  f.app.ingestion.ingest(f.payload({tenancy:[f.row(1,150,'9007199254740993')]}));
  assert.equal(f.at(building.subjectId,175).snapshot.data.rent,'9007199254740993');assert.equal(f.at(building.subjectId).snapshot.data.rent,'18446744073709551617');
  assert.deepEqual(history(f.db,building.subjectId,f.binding.timelineId,300,20,'').map(r=>r.sequence),[200,150,100]);
  assert.equal(f.db.prepare('SELECT complete FROM scans WHERE scan_key=?').get('v4-pages').complete,1);
});

test('v4 skeleton tenancy cannot cross timeline or replace a citizen; partial totals do not erase full rent',t=>{
  const f=fixture(t),citizen=f.object(1,'citizen');f.app.ingestion.ingest(f.payload({objects:[citizen]}));
  assert.throws(()=>f.app.ingestion.ingest(f.payload({tenancy:[f.row(1)]})),error=>error.status===409);
  const rental=f.row(4);f.app.ingestion.ingest(f.payload({tenancy:[rental]}));
  f.app.ingestion.ingest(f.payload({tenancy:[{...rental,observedFrame:200,rent:null,renterCount:null,households:null,complete:false}]}));
  assert.equal(f.at(rental.subjectId).snapshot.data.rent,rental.rent);assert.equal(f.app.analytics.ranking(f.binding.timelineId,'building-rent').items.length,0,'exact unsafe integer is not coerced into a numeric-only board');
  const numeric=f.row(8,100,12);f.app.ingestion.ingest(f.payload({tenancy:[numeric]}));f.app.ingestion.ingest(f.payload({tenancy:[{...numeric,observedFrame:200,rent:null,renterCount:null,households:null,complete:false}]}));assert.equal(f.at(numeric.subjectId).snapshot.data.rent,12);assert.equal(f.app.analytics.ranking(f.binding.timelineId,'building-rent').items.find(item=>item.id===numeric.subjectId).value,12,'latest known complete rental remains available after a partial scan');
  assert.throws(()=>f.app.ingestion.ingest(f.payload({timelineId:'unknown',tenancy:[rental]})),error=>error.status===409);
  const detail=f.object(4,'building',250,{position:{x:1,y:2,z:3},useType:'residential'});f.app.ingestion.ingest(f.payload({objects:[detail]}));
  assert.equal(f.at(rental.subjectId).snapshot.data.rent,rental.rent);assert.deepEqual(f.at(rental.subjectId).snapshot.data.position,{x:1,y:2,z:3});
});

test('v4 flat D2 and v3 legacy geometry normalize equally; malformed v4 is rejected and position retains y',t=>{
  const f=fixture(t),legacy=[[{x:1.25,y:99,z:-1.25},{x:2,y:10,z:3},{x:4,y:9,z:5},{x:6,y:8,z:7}]],flat=normalizeGeometry(legacy);
  for(const [id,schemaVersion,geometry]of[[1,3,legacy],[2,4,flat]])f.app.ingestion.ingest(f.payload({schemaVersion,objects:[f.object(id,'road',100,{geometry,position:{x:1.234,y:50.678,z:9.876}})]}));
  assert.deepEqual(f.at(f.object(1).subjectId).snapshot.data,f.at(f.object(2).subjectId).snapshot.data);
  for(const geometry of [legacy,[[1,2,3]],[[1,2,3,4,5,6,7,8.12]],[[1,2,3,4,5,6,7,Infinity]],[[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16]]])assert.throws(()=>f.app.ingestion.ingest(f.payload({objects:[f.object(3,'road',100,{geometry})]})),/geometry/);
});

test('late v4 tenancy before a known future building establishes only historical identity and complete history',t=>{
  const f=fixture(t),building=f.object(4,'building',200,{position:{x:1,y:2,z:3},useType:'residential'});
  f.app.ingestion.ingest(f.payload({objects:[building]}));
  f.app.ingestion.ingest(f.payload({tenancy:[f.row(4,100)]}));
  const early=f.at(building.subjectId,150);assert.equal(early.observedFrame,100);assert.equal(early.snapshot.data.rent,'18446744073709551617');assert.equal(early.snapshot.data.position,undefined);assert.equal(early.snapshot.quality.reason,'related_identity');
  const rows=history(f.db,building.subjectId,f.binding.timelineId,300,20,'');assert.deepEqual(rows.map(r=>r.sequence),[200,100]);for(const row of rows)assert.deepEqual(row.snapshot,f.at(building.subjectId,row.sequence).snapshot);
  assert.equal(f.at(building.subjectId).snapshot.data.position.y,2);assert.equal(f.at(building.subjectId,99),null);
});

test('newer v4 rental identity does not suppress late first building address/district relationships',t=>{
  const f=fixture(t),rental=f.row(4,250),building=f.object(4,'building',100,{useType:'residential'}),road=f.object(5,'road',100,{geometry:[]}),district=f.object(6,'district',100,{geometry:[]});
  f.app.ingestion.ingest(f.payload({tenancy:[rental]}));
  f.app.ingestion.ingest(f.payload({objects:[building,road,district],relations:[{fromSubjectId:building.subjectId,toSubjectId:road.subjectId,relationType:'address_on',observedFrame:100},{fromSubjectId:building.subjectId,toSubjectId:district.subjectId,relationType:'located_in',observedFrame:100}]}));
  assert.deepEqual(f.at(building.subjectId).relations.map(r=>r.relation_type).sort(),['address_on','located_in']);assert.equal(f.at(building.subjectId).snapshot.data.rent,rental.rent);
  assert.equal(f.at(building.subjectId,99),null);assert.equal(f.at(building.subjectId,150).relations.length,2);
  f.app.ingestion.ingest(f.payload({tenancy:[{...rental,observedFrame:300}]}));assert.equal(f.at(building.subjectId).relations.length,2,'narrow tenancy never expires building relationships');
});

test('narrow tenancy refreshes an existing identity custom name/address without inventing building detail',t=>{
  const f=fixture(t),skeleton={...f.object(4),relationsComplete:false,quality:{availability:'partial',reason:'related_identity'}};
  f.app.ingestion.ingest(f.payload({objects:[skeleton]}));const row={...f.row(4,200),name:{displayName:'新大厦',customName:'新大厦',nameSource:'custom',roadSubjectId:f.object(7,'road').subjectId,roadName:'大道',streetNumber:12,address:'大道 12 号'}};
  f.app.ingestion.ingest(f.payload({tenancy:[row]}));let current=f.at(row.subjectId);assert.equal(current.current_name,'新大厦');assert.equal(current.snapshot.name.address,'大道 12 号');assert.equal(current.snapshot.quality.reason,'related_identity');assert.equal(current.snapshot.data.position,undefined);
  f.app.ingestion.ingest(f.payload({tenancy:[{...row,observedFrame:150,name:{displayName:'迟到旧名'}}]}));current=f.at(row.subjectId);assert.equal(current.snapshot.name.displayName,'新大厦');assert.equal(f.at(row.subjectId,175).snapshot.name.displayName,skeleton.name.displayName);
});

test('building tenant-count board merges narrow v4 counts with building values without duplicate v3 rows',t=>{
  const f=fixture(t),building=f.object(1,'building',100,{tenantCount:2});f.app.ingestion.ingest(f.payload({frameEnd:100,objects:[building],quality:{domain:'building',scanId:'counts-building',total:3,processed:1,incremental:true,scanComplete:false}}));
  f.app.ingestion.ingest(f.payload({frameEnd:200,tenancy:[{...f.row(1,200,10),tenantCount:4}, {...f.row(4,200,0),tenantCount:3,renterCount:3,households:3}],quality:{domain:'tenancy',scanId:'counts-rental',total:2,processed:2,incremental:true,scanComplete:true}}));
  let board=f.app.analytics.ranking(f.binding.timelineId,'building-tenants');assert.deepEqual(board.items.map(x=>x.value),[4,3]);assert.equal(new Set(board.items.map(x=>x.id)).size,2);
  assert.deepEqual(f.app.analytics.ranking(f.binding.timelineId,'building-tenants',150).items.map(x=>x.value),[2]);
  const legacy=f.object(9,'building',250,{tenantCount:5,rent:50,tenancyComplete:true});f.app.ingestion.ingest(f.payload({schemaVersion:3,frameEnd:250,objects:[legacy],quality:{domain:'building',scanId:'legacy-counts',total:3,processed:1,incremental:true,scanComplete:false}}));board=f.app.analytics.ranking(f.binding.timelineId,'building-tenants');assert.deepEqual(board.items.map(x=>x.value),[5,4,3]);
});

test('v4 progress and relation references are strict while legal empty skipped-road terminal pages close',t=>{
  const settings=validateSettings({collector:{maxReadMsPerUpdate:.15,targetPartKiB:1.5,maxOutboundQueueMiB:.5}});assert.equal(settings.collector.maxReadMsPerUpdate,.15);assert.equal(settings.collector.targetPartKiB,1.5);assert.equal(settings.collector.maxOutboundQueueMiB,1);assert.throws(()=>validateSettings({collector:{maxReadMsPerUpdate:0}}),/无效/);
  const f=fixture(t),q={domain:'road',scanId:'roads',total:3,processed:3,skipped:3,scanComplete:true,emptyDomain:true};
  for(const quality of [{...q,processed:4},{...q,processed:2},{...q,skipped:4},{...q,scanComplete:1}])assert.throws(()=>validateEnvelope(f.payload({quality})),/v4/);
  f.app.ingestion.ingest(f.payload({kind:'road',quality:q}));assert.equal(f.db.prepare('SELECT total,processed,complete FROM scans').get().complete,1);
  const a=f.object(1),b=f.object(2);for(const relation of [{fromSubjectId:'other:1:1',toSubjectId:b.subjectId,relationType:'address_on'},{fromSubjectId:a.subjectId,toSubjectId:b.subjectId,relationType:'address_on',observedFrame:301}])assert.throws(()=>f.app.ingestion.ingest(f.payload({objects:[a,b],relations:[relation]})),/v4/);
});

test('v3-to-v4 conversion roundtrips tenancy semantics, keeps unverified roads, and repaging keeps per-object frames',()=>{
  const sessionId='session',object={subjectId:'session:1:7',entityRef:{sessionId,index:1,version:7},name:{displayName:'住宅',address:'大街1号'},kind:'building',observedFrame:100,relationsComplete:true,data:{period:'unknown',unit:'game_raw',tenantCount:4,renterCount:4,residentialHouseholdCount:3,rent:'18446744073709551617',tenancyComplete:true,tenantsObservedFrame:110,tenantsScanStartFrame:90,position:{x:1,y:2,z:3}}};
  const row=tenancyRow(object),back=tenancyObject(row);for(const key of ['subjectId','entityRef','name'])assert.deepEqual(back[key],object[key]);for(const key of ['tenantCount','renterCount','residentialHouseholdCount','rent','tenancyComplete','tenantsObservedFrame','tenantsScanStartFrame'])assert.equal(back.data[key],object.data[key]);
  const capture={type:'capture',domain:'tenancy',payload:{schemaVersion:3,objects:[object],relations:[{}],metrics:[],quality:{},frameStart:90,frameEnd:110}},converted=convertCapture(capture);assert.deepEqual(converted.payload.tenancy,[row]);assert.deepEqual(converted.payload.objects,[]);assert.deepEqual(converted.payload.relations,[]);assert.ok(capture.payload.objects.length,'source immutable');
  const pages=Array.from({length:20},(_,i)=>({type:'capture',domain:'road',payload:{schemaVersion:3,sessionId,kind:'road',gameDate:'2037-01-01',gameTime:'08:00:00',reason:'scan',captureId:'c'+i,messageId:'m'+i,frameStart:0,frameEnd:100+i,partIndex:0,partCount:1,objects:[{...object,subjectId:`session:${i}:7`,entityRef:{sessionId,index:i,version:7},kind:'road',observedFrame:100+i,data:{geometry:[]}}],relations:[],metrics:[],events:[],layers:[],quality:{scanId:'r',total:20,processed:i+1,scanComplete:i===19}}}));
  const v4=pages.map(convertCapture),packed=repage(v4,128);assert.equal(packed.length,1);assert.equal(packed[0].payload.objects.length,20);assert.deepEqual(packed[0].payload.objects.map(o=>o.observedFrame),pages.map(p=>p.payload.frameEnd));assert.equal(packed[0].payload.quality.scanComplete,true);assert.equal(packed[0].payload.partCount,1);
  const paused=structuredClone(v4.slice(0,2));paused[1].payload.paused=true;assert.equal(repage(paused,128).length,2,'pause boundary retains capture metadata');const midnight=structuredClone(v4.slice(0,2));midnight[1].payload.gameDate='2037-01-02';assert.equal(repage(midnight,128).length,2,'day boundary retains observed date');
});
