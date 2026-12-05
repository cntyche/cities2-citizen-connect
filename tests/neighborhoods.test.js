import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openDatabase } from '../backend/db.js';
import { createServer } from '../backend/server.js';
import { subjectAt } from '../backend/services/context.js';
import { parseAiEnvironment, chatEndpoint } from '../backend/ai/environment.js';
import { labelFor, unitLabel, periodLabel, simulationDate } from '../backend/public/js/locale.js';
import { raw } from '../backend/public/js/components/ui.js';

async function fixture(t) {
  const db=openDatabase(':memory:'),server=createServer({db});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));db.close();});
  const origin=`http://127.0.0.1:${server.address().port}`;
  const request=async(path,body)=>{const r=await fetch(origin+path,{method:body?'POST':'GET',headers:{'content-type':'application/json'},body:body?JSON.stringify(body):undefined});return {http:r.status,...await r.json()};};
  const sessionId=randomUUID(),binding=await request('/api/v1/collector/hello',{sessionId,cityName:'邻里测试',supportedSchemas:[3],worldLoaded:true});
  const {cityKey,timelineId}=binding,base=`/api/v1/cities/${cityKey}/timelines/${timelineId}`;
  const object=(index,kind,name,data,frame=100)=>({subjectId:`${sessionId}:${index}:1`,entityRef:{sessionId,index,version:1},kind,name:{displayName:name,nameSource:'custom'},relationsComplete:true,observedFrame:frame,data});
  const capture=(objects,relations=[],quality={},frame=100)=>({schemaVersion:3,messageId:randomUUID(),captureId:randomUUID(),cityKey,timelineId,sessionId,kind:'building',partIndex:0,partCount:1,gameDate:'2000-01-11',gameTime:'08:00:00',frameStart:100,frameEnd:frame,collectedAtUtc:new Date().toISOString(),objects,relations,metrics:[],quality});
  return {db,server,request,base,object,capture,binding};
}

test('AI environment accepts the supplied label format without exposing key values',()=>{
  const values=parseAiEnvironment('key test-value\nurl https://example.invalid/v1\nmodel example-model');
  assert.equal(values.OPENAI_API_KEY,'test-value');assert.equal(values.OPENAI_MODEL,'example-model');
  assert.equal(values.OPENAI_BASE_URL,'https://example.invalid/v1/chat/completions');
  assert.equal(chatEndpoint('https://example.invalid'),'https://example.invalid/v1/chat/completions');
  assert.equal(chatEndpoint('https://example.invalid/v1/chat/completions'),'https://example.invalid/v1/chat/completions');
  assert.equal(parseAiEnvironment('model id：auto').OPENAI_MODEL,'auto');
});

test('presentation translates known fields and summarizes long evidence identifiers',()=>{
  assert.equal(labelFor('electricity.consumption'),'用电需求');
  assert.equal(labelFor('budget.income:TaxOffice'),'预算收入 · 办公税');
  assert.equal(unitLabel('game_raw'),'游戏原始值');assert.equal(periodLabel('unknown'),'统计周期待确认');
  assert.equal(simulationDate('2000-01-11',{year:2000,month:11,simulationDay:11}),'2000年11月 · 模拟日 11');
  const html=raw('来源',{evidenceIds:['sensitive-looking-but-public-long-reference'],land_valueCoverage:{cells:60}});
  assert.ok(!html.includes('sensitive-looking-but-public-long-reference'));assert.ok(html.includes('1 条来源记录'));assert.ok(html.includes('有效格点'));
});

test('building business totals combine tenants and resident pagination carries members and coverage',async t=>{
  const f=await fixture(t),building=f.object(1,'building','腾讯科技有限公司',{tenantCount:4,rent:40,tenantListPartial:false}),member=f.object(2,'citizen','住户甲',{}),household=f.object(3,'household','甲一家',{rent:10,memberIds:[member.subjectId]}),a=f.object(4,'company','不能编辑的品牌甲',{propertyId:building.subjectId,income:100,profit:10,rentPaid:10}),b=f.object(5,'company','不能编辑的品牌乙',{propertyId:building.subjectId,income:200,profit:-5,rentPaid:20});
  const renters=[household,a,b];
  await f.request('/api/v1/collector/captures',f.capture([building,member,...renters],renters.map(r=>({fromSubjectId:r.subjectId,toSubjectId:building.subjectId,relationType:'rents'}))));
  const businesses=await f.request(f.base+'/businesses');
  assert.equal(businesses.items[0].nameAtCapture,'腾讯科技有限公司');assert.equal(businesses.items[0].companyCount,2);assert.equal(businesses.items[0].totals.income,300);assert.equal(businesses.items[0].totals.profit,5);
  const first=await f.request(`${f.base}/buildings/${building.subjectId}/tenants?limit=1`);
  assert.equal(first.items.length,1);assert.ok(first.nextCursor);assert.equal(first.quality.observed,3);assert.equal(first.quality.total,4);assert.equal(first.quality.availability,'partial');assert.equal(first.items[0].members[0].name,'住户甲');
  const next=await f.request(`${f.base}/buildings/${building.subjectId}/tenants?limit=2&cursor=${first.nextCursor}`);assert.equal(next.items.length,2);assert.equal(next.nextCursor,null);
});

test('independent building sampling retains older rent with its own observation time',async t=>{
  const f=await fixture(t),building=f.object(1,'building','甲楼',{tenantCount:2,rent:80,tenantsObservedFrame:100,tenantListPartial:false});
  await f.request('/api/v1/collector/captures',f.capture([building]));
  const newer={...building,observedFrame:200,data:{tenantCount:3,tenantListPartial:true}};
  await f.request('/api/v1/collector/captures',f.capture([newer],[],{},200));
  const current=subjectAt(f.db,building.subjectId,200);assert.equal(current.snapshot.data.rent,80);assert.equal(current.snapshot.data.tenantsObservedFrame,100);assert.equal(current.snapshot.data.tenantCount,3);assert.equal(current.snapshot.data.tenantListPartial,true);
  assert.equal(subjectAt(f.db,building.subjectId,99),null);
});

test('incremental scan rankings include every committed page rather than the last page',async t=>{
  const f=await fixture(t),a=f.object(1,'building','甲楼',{rent:100}),b=f.object(2,'building','乙楼',{rent:20},200),scanId=randomUUID();
  await f.request('/api/v1/collector/captures',f.capture([a],[],{incremental:true,scanId,domain:'building',total:2,processed:1,scanComplete:false}));
  assert.equal((await f.request(f.base+'/rankings/building-rent')).quality.scope,'observed_objects');
  await f.request('/api/v1/collector/captures',f.capture([b],[],{incremental:true,scanId,domain:'building',total:2,processed:2,scanComplete:true},200));
  const board=await f.request(f.base+'/rankings/building-rent');assert.equal(board.quality.scope,'complete_scan');assert.equal(board.items.length,2);assert.equal(board.items[0].name,'甲楼');
});

// The rentalScanId/rentalComplete-only fixture is superseded by independent tenancy observations:
// neither field is ever emitted by the collector. Relation expiration remains
// covered by citizen-connect.test.js and v6 out-of-order observation tests.

test('profile history sorts by observation time and its cursor has no duplicates',async t=>{
  const f=await fixture(t),building=f.object(1,'building','甲楼',{},100);
  for(const frame of [100,300,200]) await f.request('/api/v1/collector/captures',f.capture([{...building,observedFrame:frame,data:{tenantCount:frame}}],[],{},frame));
  const first=await f.request(`${f.base}/buildings/${building.subjectId}/history?limit=2`);
  assert.deepEqual(first.items.map(row=>row.observed_frame),[300,200]);assert.ok(first.nextCursor);
  const next=await f.request(`${f.base}/buildings/${building.subjectId}/history?limit=2&cursor=${encodeURIComponent(first.nextCursor)}`);
  assert.deepEqual(next.items.map(row=>row.observed_frame),[100]);assert.equal(next.nextCursor,null);
});

test('map retains districts and buildings when many roads hit their per-layer limit',async t=>{
  const f=await fixture(t),district=f.object(1,'district','甲区',{position:{x:0,z:0},geometry:[{x:0,z:0},{x:100,z:0},{x:100,z:100}]}),building=f.object(2,'building','公司品牌，55 丁香街',{position:{x:20,z:20},districtId:district.subjectId});
  const roads=Array.from({length:10},(_,i)=>f.object(i+10,'road',`道路${i}`,{geometry:[[{x:0,z:0},{x:1,z:1},{x:2,z:2},{x:3,z:3}]]}));
  await f.request('/api/v1/collector/captures',f.capture([district,building,...roads]));
  await f.server.v1.settings();
  const config=structuredClone(f.server.v1.settings());config.ui.maxMapFeaturesPerResponse=10;
  const response=await fetch(`http://127.0.0.1:${f.server.address().port}/api/v1/settings`,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify(config)});assert.equal(response.status,200);
  const map=await f.request(`${f.base}/map/layers`),objects=map.items.find(layer=>layer.kind==='entities').features;
  assert.ok(objects.some(o=>o.kind==='building'));assert.ok(objects.some(o=>o.kind==='district'));assert.equal(map.quality.truncated,true);
  assert.equal(objects.find(o=>o.kind==='building').name.displayName,'55 丁香街');
});
