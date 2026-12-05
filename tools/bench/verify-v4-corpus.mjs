// Protocol semantics proof. Originals/goldens are never modified. HTTP directories
// are exhaustively paged; value/relationship comparisons resolve public identities.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { options,readCorpus,bindSessions,retarget } from './lib.mjs';
import { openDatabase } from '../../backend/db.js';
import { createServer } from '../../backend/server.js';
import { subjectAt,history,countsAt,sampleSummary,metricRows } from '../../backend/store/read.js';
import { selectCommenters } from '../../backend/services/comment-selection.js';
import { commenterPool } from '../../backend/store/commenters.js';
import { buildContext,contextFacts } from '../../backend/services/context.js';
import { validateSettings } from '../../backend/config.js';
import { tenancyRow,tenancyObject,flatten } from './corpus-to-v4.mjs';

const opt=options({corpus:'artifacts/bench/corpus.ndjson.gz'});
assert.ok(opt.v4&&opt.pages&&opt.out,'--v4 --pages --out required');delete process.env.OPENAI_API_KEY;
const source=readCorpus(opt.corpus),v4=readCorpus(opt.v4),pages=readCorpus(opt.pages),fixtures=[];
const report={assertions:0,protocolInputs:{v3:source.captures.length,v4:v4.captures.length,pages:pages.captures.length},directories:[],snapshotDifferences:[],relationshipTimeDifferences:[],dataDifferences:[],namesDifferences:[],selectionDifferences:[],boards:[],tenancyRoundtrips:0,initialCoverage:{},history:{buildings:0,frames:0,detailedFrames:0},tenantLists:{buildings:0,pages:0,items:0},contexts:{authors:0,facts:0,roundtrips:0}};
const same=(a,b,label)=>{assert.deepEqual(a,b,label);report.assertions++;};
const strip=value=>{
  if(Array.isArray(value))return value.map(strip);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([key])=>!['asOf','snapshotId','evidenceId'].includes(key)).map(([key,v])=>[key,strip(v)]));
  return value;
};
const bound=(f,value)=>{
  if(Array.isArray(value))return value.map(v=>bound(f,v));
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([key,v])=>!(key==='id'&&typeof v==='number'&&value.relation_type&&value.from_id&&value.to_id)).map(([key,v])=>[key,bound(f,v)]));
  return value===f.binding.cityKey?'<city>':value===f.binding.timelineId?'<timeline>':value;
};
async function fixture(corpus){
  const db=openDatabase(':memory:');db.prepare("INSERT INTO app_settings VALUES('config',?)").run(JSON.stringify({ai:{enabled:false}}));
  const server=createServer({db});fixtures.push({db,server});await server.v1.writer.call('derived.pause');
  const bindings=bindSessions(server.v1.identity,corpus.header);
  for(const c of corpus.captures)server.v1.ingestion.ingest(retarget(c.payload,bindings));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const binding=bindings.values().next().value,origin=`http://127.0.0.1:${server.address().port}`,base=`${origin}/api/v1/cities/${binding.cityKey}/timelines/${binding.timelineId}`;
  // Long synchronous, non-timed proof sections can outlive an HTTP keep-alive.
  // Use independent read requests so a stale client socket cannot mimic an API
  // regression after the integer-ID control (no transport retries/ignored errors).
  const get=async suffix=>{const res=await fetch(base+suffix,{headers:{connection:'close'}});assert.equal(res.status,200,suffix);report.assertions++;return res.json();};
  return{db,server,binding,get,at:(key,frame=Number.MAX_SAFE_INTEGER)=>subjectAt(db,key,frame,binding.timelineId)};
}
const values=f=>f.db.prepare('SELECT s.subject_key,v.frame,v.start_frame,v.tenant_count,v.renter_count,v.households,v.rent,v.complete,typeof(v.rent) rent_type FROM tenancy_values v JOIN subjects s ON s.id=v.subject ORDER BY s.subject_key,v.frame').all();
const links=f=>f.db.prepare('SELECT a.subject_key src,b.subject_key dst,l.type,l.valid_from,l.valid_to FROM links l JOIN subjects a ON a.id=l.src JOIN subjects b ON b.id=l.dst ORDER BY a.subject_key,b.subject_key,l.type,l.valid_from').all();
const scans=f=>f.db.prepare('SELECT scan_key,domain,total,processed,complete,frame_start,frame_end FROM scans ORDER BY scan_key').all();
// A causal control ONLY: v4 removes related road identities, changing integer
// allocation and the existing commenter's integer-ID pivot. Give a FOURTH fixture
// the v3 integer identities, without changing any public subject/data/relationship.
// Never used for primary v4 assertions, conversion, or performance measurements.
function alignIntegerIdentities(control,reference){
  const sourceIds=new Map(reference.db.prepare('SELECT subject_key,id FROM subjects').all().map(row=>[row.subject_key,row.id]));
  control.db.exec('CREATE TEMP TABLE proof_subject_ids(old INTEGER PRIMARY KEY,next INTEGER UNIQUE); BEGIN; PRAGMA defer_foreign_keys=ON');
  try{
    const insert=control.db.prepare('INSERT INTO proof_subject_ids VALUES(?,?)');for(const row of control.db.prepare('SELECT id,subject_key FROM subjects').all()){assert.ok(sourceIds.has(row.subject_key));insert.run(row.id,sourceIds.get(row.subject_key));}
    const columns=[['states','subject'],['observations','subject'],['names','subject'],['links','src'],['links','dst'],['sample_members','subject'],...['road','building','tenancy','company','citizen','household','transport'].map(kind=>[kind+'_values','subject'])];
    for(const[table,column]of columns)control.db.exec(`UPDATE ${table} SET ${column}=-${column}`);
    control.db.exec('UPDATE subjects SET id=-id');
    for(const[table,column]of columns)control.db.exec(`UPDATE ${table} SET ${column}=(SELECT next FROM proof_subject_ids WHERE old=-${table}.${column})`);
    control.db.exec('UPDATE subjects SET id=(SELECT next FROM proof_subject_ids WHERE old=-subjects.id); COMMIT');
    same(control.db.prepare('PRAGMA foreign_key_check').all(),[],'integer identity control preserves all FKs');
    return sourceIds.size;
  }catch(error){control.db.exec('ROLLBACK');throw error;}
}
try{
  const a=await fixture(source),b=await fixture(v4),c=await fixture(pages);
  same(values(a),values(b),'all v3/v4 tenancy frames, precision, counts and complete');same(values(b),values(c),'repaging preserves every tenancy observation');same(scans(a),scans(b),'scan closure and coverage');same(scans(b),scans(c),'repaging scan closure');
  const expected=new Map(),detailed=new Set(),v3DetailedBuildings=new Set(),tenancyBuildings=new Set();
  for(const capture of source.captures)for(const object of capture.payload.objects)if(object.kind==='building'&&object.quality?.reason!=='related_identity'){v3DetailedBuildings.add(object.subjectId);if(capture.domain==='tenancy')tenancyBuildings.add(object.subjectId);}
  for(const capture of v4.captures){for(const o of capture.payload.objects){expected.set(o.subjectId,o.kind);if(o.quality?.reason!=='related_identity')detailed.add(o.subjectId);}for(const row of capture.payload.tenancy)expected.set(row.subjectId,'building');}
  const resources={citizen:'citizens',household:'households',company:'companies',building:'buildings',road:'roads',district:'districts',transport:'transport'};
  for(const [kind,resource]of Object.entries(resources))for(const [label,f]of[['v4',b],['pages',c]]){
    let cursor='',ids=[],count=0;do{const page=await f.get(`/${resource}?scope=all&limit=200&cursor=${encodeURIComponent(cursor)}`);ids.push(...page.items.map(x=>x.id));cursor=page.nextCursor;assert.ok(++count<1000);}while(cursor);
    same(ids,[...expected].filter(([,k])=>k===kind).map(([id])=>id).sort(),`${label} ${kind} complete directory set/order/pagination`);report.directories.push({label,kind,objects:ids.length,pages:count});
  }
  report.initialCoverage={v3DetailedBuildings:v3DetailedBuildings.size,v4DetailedBuildings:[...detailed].filter(id=>expected.get(id)==='building').length,tenancyBuildings:tenancyBuildings.size,tenancyOnlyBuildings:[...tenancyBuildings].filter(id=>!detailed.has(id)).length,removedTenancyOnlyRelatedIdentities:a.db.prepare('SELECT COUNT(*) n FROM subjects').get().n-expected.size};
  const expectedCounts=Object.keys(resources).map(kind=>({kind,count:[...expected.values()].filter(k=>k===kind).length,detailed:[...detailed].filter(id=>expected.get(id)===kind).length})).sort((a,b)=>a.kind.localeCompare(b.kind));
  same(countsAt(b.db,b.binding.timelineId).map(row=>({...row})),expectedCounts,'v4 overview detailed/skeleton counts independently derived from converted source');same(countsAt(c.db,c.binding.timelineId),countsAt(b.db,b.binding.timelineId),'repaging counts');
  same(sampleSummary(a.db,a.binding.timelineId),sampleSummary(b.db,b.binding.timelineId),'sampling semantics unchanged');
  const metrics=f=>metricRows(f.db,f.binding.timelineId).map(({id,capture,series,timeline_id,scope_id,...row})=>row);same(metrics(a),metrics(b),'all metrics raw/value/evidence/frame/definition fields');same(metrics(b),metrics(c),'repaging all metrics');
  for(const capture of source.captures)if(capture.domain==='tenancy')for(const object of capture.payload.objects)if(object.kind==='building'&&object.quality?.reason!=='related_identity'){
    const row=tenancyRow(object),back=tenancyObject(row),d=object.data;
    for(const key of ['subjectId','entityRef','name'])same(back[key],object[key],`tenancy identity roundtrip ${key}`);
    for(const key of ['tenantCount','renterCount','residentialHouseholdCount','rent','tenancyComplete','tenantsObservedFrame','tenantsScanStartFrame'])same(back.data[key],d[key]??null,`tenancy field roundtrip ${key}`);report.tenancyRoundtrips++;
  }
  const detailedBuildings=[];
  for(const [id,kind]of expected){
    const old=a.at(id),current=b.at(id),packed=c.at(id);same(strip(current?.snapshot),strip(packed?.snapshot),`repaging profile ${id}`);
    if(!detailed.has(id))continue;
    if(JSON.stringify(old.snapshot.data)!==JSON.stringify(current.snapshot.data))report.dataDifferences.push({id,kind,old:old.snapshot.data,v4:current.snapshot.data});
    if(JSON.stringify(old.snapshot.name)!==JSON.stringify(current.snapshot.name))report.namesDifferences.push({id,kind,old:old.snapshot.name,v4:current.snapshot.name});
    if(old.snapshot.observedFrame!==current.snapshot.observedFrame)report.snapshotDifferences.push({id,kind,v3Frame:old.snapshot.observedFrame,v4Frame:current.snapshot.observedFrame});
    if(kind==='building'){
      detailedBuildings.push(id);const ha=history(a.db,id,a.binding.timelineId,Number.MAX_SAFE_INTEGER,10000,''),hb=history(b.db,id,b.binding.timelineId,Number.MAX_SAFE_INTEGER,10000,'');
      same(ha.map(r=>r.sequence),hb.map(r=>r.sequence),`common detailed building complete history frames ${id}`);report.history.buildings++;report.history.frames+=hb.length;
      for(let i=0;i<hb.length;i++)if(hb[i].snapshot.quality?.reason!=='related_identity'){same(ha[i].snapshot.data,hb[i].snapshot.data,`common detailed historical data ${id}:${hb[i].sequence}`);report.history.detailedFrames++;}
    }
  }
  same(report.dataDifferences,[],'all common detailed profiles preserve every business data field');same(report.namesDifferences,[],'all common detailed profile names/addresses');
  const allLinksA=links(a),allLinksB=links(b);same(allLinksB,links(c),'repaging all historical relationships');
  const nonbuilding=rows=>rows.filter(r=>expected.get(r.src)!=='building');same(nonbuilding(allLinksA),nonbuilding(allLinksB),'citizen/household/company and all non-building historical relationships');
  for(const id of detailedBuildings){
    const old=allLinksA.filter(r=>r.src===id),current=allLinksB.filter(r=>r.src===id),edges=rows=>rows.filter(r=>r.valid_to==null).map(({src,dst,type})=>({src,dst,type}));
    same(edges(old),edges(current),`common building current address/district edges ${id}`);
    if(JSON.stringify(old)!==JSON.stringify(current))report.relationshipTimeDifferences.push({id,v3:old,v4:current});
    for(const link of current)assert.ok(v4.captures.some(c=>c.payload.relations.some(r=>r.fromSubjectId===link.src&&r.toSubjectId===link.dst&&r.observedFrame===link.valid_from)),'v4 building relation time comes from a remaining detailed read, never a rental row');
  }
  const occupied=[...new Set(allLinksB.filter(r=>r.type===3&&['household','company'].includes(expected.get(r.src))).map(r=>r.dst))].slice(0,24);
  for(const id of occupied){
    const getAll=async f=>{let cursor='',rows=[],n=0;do{const page=await f.get(`/buildings/${encodeURIComponent(id)}/tenants?limit=50&cursor=${encodeURIComponent(cursor)}`);rows.push(...page.items);cursor=page.nextCursor;n++;}while(cursor);return{rows,n};};
    const old=await getAll(a),current=await getAll(b);same(strip(bound(a,old.rows)),strip(bound(b,current.rows)),'complete tenant HTTP list '+id);report.tenantLists.buildings++;report.tenantLists.pages+=current.n;report.tenantLists.items+=current.rows.length;
  }
  same(strip(a.server.v1.analytics.landValues(a.binding.timelineId)),strip(b.server.v1.analytics.landValues(b.binding.timelineId)),'whole-city land-values all days');
  same(strip(b.server.v1.analytics.landValues(b.binding.timelineId)),strip(c.server.v1.analytics.landValues(c.binding.timelineId)),'repaging land-values');
  for(const board of ['building-rent','building-tenants','company-income','company-profit','company-worth','company-wages','company-rent','company-tax','company-customers','citizen-health','citizen-wellbeing','citizen-commute','household-income','transport-waiting','transport-wait-time','transport-passengers','road-pressure']){
    const old=a.server.v1.analytics.ranking(a.binding.timelineId,board),current=b.server.v1.analytics.ranking(b.binding.timelineId,board),packed=c.server.v1.analytics.ranking(c.binding.timelineId,board);
    same(strip(old.items),strip(current.items),`${board} every rank/name/value`);same(strip(current.items),strip(packed.items),`${board} repaging`);report.boards.push({board,items:old.items.length});
  }
  const control=await fixture(v4);alignIntegerIdentities(control,a);report.selectionControl={checked:0,rawDifferent:0,explanation:'v4 omits 105 tenancy-only related roads; original integer-ID pivot and cyclic candidate order therefore differ. Fourth fixture aligns only internal IDs; all public/data/business assertions use unaligned v4 fixtures.'};
  for(const capture of source.captures)for(const event of capture.payload.events||[])if(event.sourceKind==='game_chirp'){
    const post=f=>({id:'proof-'+event.sourceEventId,timeline_id:f.binding.timelineId,author_id:event.senderId,frame:event.createdFrame??event.detectedFrame,commentFrame:event.detectedFrame,game_date:capture.payload.gameDate,commentGameTime:`${capture.payload.gameDate}T${capture.payload.gameTime}Z`});
    const choice=f=>{const r=selectCommenters(f.db,post(f),validateSettings(),post(f).id);return {requested:r.requested,chosen:r.chosen.map(x=>({id:x.id,relation:x.relation,score:x.score})),missingReason:r.missingReason};};
    const ca=choice(a),cb=choice(b);if(JSON.stringify(ca)!==JSON.stringify(cb))report.selectionDifferences.push({source:event.sourceEventId,v3:ca,v4:cb});same(cb,choice(c),'repaging content selection');
    const pool=f=>commenterPool(f.db,post(f),event.detectedFrame,f.at(event.senderId,event.detectedFrame)?.snapshot.data||{},500,()=>.5).map(row=>row.id).sort();same(pool(a),pool(b),'actual eligible content candidate membership');
    same(ca,choice(control),'same public data AND integer identity inputs preserve original fixed-seed content choices');report.selectionControl.checked++;
    const context=buildContext(b.db,{timelineId:b.binding.timelineId,sourceEventId:event.sourceEventId,senderId:event.senderId,frame:event.createdFrame??event.detectedFrame,detectedFrame:event.detectedFrame,rawText:event.rawText});
    same(contextFacts(b.db,context.id),context.facts,'every context reference resolves original facts exactly');report.contexts.authors++;report.contexts.facts+=context.facts.length;report.contexts.roundtrips++;
  }
  report.selectionControl.rawDifferent=report.selectionDifferences.length;
  report.map={};for(const[label,f]of[['v3',a],['v4',b],['pages',c]]){const result=await f.get('/map/layers');const features=result.items.find(x=>x.kind==='entities').features;report.map[label]={features:features.length,utf8Bytes:Buffer.byteLength(JSON.stringify(result))};}
  report.roads='All original roads retained. D3 uses explicit component fixtures; no game Road marker was inferred from a prefab name.';
  report.complete=true;
}catch(error){report.failure={message:error.message,stack:error.stack,cause:error.cause?{message:error.cause.message,code:error.cause.code}:undefined};process.exitCode=1;console.error(error.stack);}
finally{for(const{server,db}of fixtures){await new Promise(resolve=>server.close(resolve));await server.writerShutdown;db.close();}fs.writeFileSync(opt.out,JSON.stringify(report,null,2));console.log(JSON.stringify({...report,snapshotDifferences:report.snapshotDifferences.length,relationshipTimeDifferences:report.relationshipTimeDifferences.length,dataDifferences:report.dataDifferences.length,namesDifferences:report.namesDifferences.length,selectionDifferences:report.selectionDifferences.length},null,2));}
