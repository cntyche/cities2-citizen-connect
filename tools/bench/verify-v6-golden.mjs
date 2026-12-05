// Explicit v5 -> v6 compatibility proof. The input goldens are never rewritten.
// Fields outside the explicit schema compatibility rules are compared recursively after these narrow
// translations; independent assertions additionally preserve values and ordering.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { options,readCorpus } from './lib.mjs';
import { normalizeGeometry } from '../../backend/store/values.js';
const opt=options({expected:'artifacts/bench/golden-v5.json',actual:'artifacts/bench/api-candidate.json'});
const expected=JSON.parse(fs.readFileSync(opt.expected,'utf8')),actual=JSON.parse(fs.readFileSync(opt.actual,'utf8'));
assert.deepEqual(Object.keys(actual.endpoints),Object.keys(expected.endpoints),'all 61 endpoint names and their order must remain');
assert.equal(Object.keys(actual.endpoints).length,61);
const source=readCorpus(opt.corpus||'artifacts/bench/corpus.ndjson.gz'),sourceRents=new Map(),rentalHistory=new Map(),sourceFrames=new Map();
for(const {payload} of source.captures)for(const object of payload.objects||[]){
  const subjectKey=source.header.sessions.reduce((key,s)=>key.replace(s.sessionKey,'<session>'),object.subjectId);
  if(!sourceFrames.has(subjectKey))sourceFrames.set(subjectKey,new Map());sourceFrames.get(subjectKey).set(object.observedFrame,{gameTime:payload.gameTime,date:payload.gameDate});
  if(object.kind!=='building'||object.data?.rent==null)continue;
  const key=source.header.sessions.reduce((key,s)=>key.replace(s.sessionKey,'<session>'),object.subjectId),frame=object.data.tenantsObservedFrame??object.observedFrame,prior=sourceRents.get(key);
  const observation={frame,value:object.data.rent,data:object.data};
  if(!prior||frame>=prior.frame)sourceRents.set(key,observation);
  if(!rentalHistory.has(key))rentalHistory.set(key,[]);rentalHistory.get(key).push(observation);
}
const rentAt=(key,frame)=>(rentalHistory.get(key)||[]).filter(row=>row.frame<=frame).sort((a,b)=>a.frame-b.frame).at(-1);
// §5.4 history snapshots now use the profile's name reconstruction. The v5
// profile already represents an absent name address as null.
const historyName=snapshot=>({...snapshot,name:{...snapshot.name,address:snapshot.name.address??null}});
const clone=structuredClone, observations=new Set(['snapshotId','evidenceId']);
function clean(value,path='',endpoint=''){
  if(Array.isArray(value))return value.map((item,index)=>clean(item,`${path}[${index}]`,endpoint));
  if(!value||typeof value!=='object')return value;
  const result={};for(const[key,item]of Object.entries(value)){
    if(observations.has(key)&&typeof item==='string'&&(item.startsWith('obs:')||item.includes('<session>:'))){result[key]='<observation>';continue;}
    if(['geometry','footprint'].includes(key)){result[key]=normalizeGeometry(item);continue;}
    if(key==='evidenceIds'&&Array.isArray(item)&&((endpoint.startsWith('ranking.district-')||endpoint==='profile.district')&&!path.includes('quality'))){result.evidenceCount=item.length;continue;}
    if(key==='scanId'&&path.endsWith('.sampling'))continue;
    if(key==='version'&&endpoint==='status')continue;
    if(key==='version'&&path.endsWith('.data.status')&&endpoint==='overview')continue;
    if(key==='id'&&endpoint==='metrics'&&path.includes('.items[')){result.id='<metric-cursor>';continue;}
    if(endpoint==='overview'&&path.includes('.metrics[')&&['id','data_json'].includes(key))continue;
    if(endpoint==='building.names'&&['id','data_json'].includes(key))continue;
    if((endpoint==='reports'||endpoint==='overview')&&['aggregate_version','aggregateVersion'].includes(key)){result[key]='<daily-version>';continue;}
    if((endpoint==='reports'||endpoint==='overview')&&key==='evidenceIds'&&path.includes('.metrics.'))continue;
    if(key==='data_json'&&typeof item==='string'&&(endpoint==='reports'||endpoint==='overview'&&path.includes('.reports['))){result[key]=clean(JSON.parse(item),`${path}.reportData`,endpoint);continue;}
    if(key==='datasetVersion'&&endpoint==='forecast'){result[key]=item.split(',').map(entry=>entry.split(':')[0]).join(',');continue;}
    result[key]=clean(item,`${path}.${key}`,endpoint);
  }return result;
}
function mapProjection(endpoint){const body=clone(endpoint);for(const layer of body.body.items||[])if(layer.kind==='entities')for(let index=0;index<layer.features.length;index++){const o=layer.features[index];layer.features[index]={subjectId:o.subjectId,kind:o.kind,observedFrame:o.observedFrame,name:Object.fromEntries(['displayName','customName','address'].filter(key=>o.name[key]!==undefined).map(key=>[key,o.name[key]])),data:Object.fromEntries(['position','geometry','footprint','districtId','useType','tenantCount','rent','landValue','segmentCount'].filter(key=>o.data[key]!==undefined).map(key=>[key,o.data[key]]))};}return body;}
function diff(a,b,path='',out=[]){if(JSON.stringify(a)===JSON.stringify(b))return out;if(a&&b&&typeof a==='object'&&typeof b==='object'&&Array.isArray(a)===Array.isArray(b)){for(const key of new Set([...Object.keys(a),...Object.keys(b)]))diff(a[key],b[key],`${path}.${key}`,out);}else out.push({path,expected:a,actual:b});return out;}
const summary=[],unexpected=[];let independentAssertions=0;
for(const name of Object.keys(expected.endpoints)){
  const old=expected.endpoints[name],current=actual.endpoints[name];assert.ok(current,`missing endpoint ${name}`);assert.equal(current.status,200,`${name} must return 200`);independentAssertions++;
  const rawIdentical=JSON.stringify(old)===JSON.stringify(current);
  if(name.endsWith('.history')){
    assert.equal(current.body.items.length<=old.body.items.length,true,`${name} compact history cannot expand this corpus`);
     for(const row of current.body.items){assert.deepEqual(Object.keys(row).sort(),['sequence','observed_frame','game_date','first_frame','last_frame','confirmations','snapshot'].sort());assert.ok(row.snapshot.observedFrame<=row.observed_frame);assert.ok(row.confirmations>=1);const prior=old.body.items.find(item=>item.observed_frame===row.observed_frame);assert.ok(prior,`${name} frame exists in source`);const snapshot=historyName(clone(prior.snapshot)),rental=rentAt(snapshot.subjectId,row.observed_frame);if(snapshot.kind==='building'&&rental){for(const field of ['rent','renterCount','residentialHouseholdCount','tenancyComplete','tenantsScanStartFrame'])if(rental.data[field]!=null)snapshot.data[field]=rental.data[field];snapshot.data.tenantsObservedFrame=rental.frame;}snapshot.observedFrame=row.last_frame<=row.observed_frame?row.last_frame:row.first_frame;const observed=sourceFrames.get(snapshot.subjectId)?.get(snapshot.observedFrame);assert.ok(observed,`${name} reported observation exists in corpus`);snapshot.observedGameTime=observed.gameTime;assert.equal(row.game_date,observed.date);assert.deepEqual(clean(row.snapshot,'snapshot',name),clean(snapshot,'snapshot',name),`${name} source-frame snapshot fields and independent tenancy values`);independentAssertions++;}
    summary.push({endpoint:name,rawIdentical,expectedDifference:true,rule:'§9 history intervals/value frames; source-frame data independently checked',unexpected:0});continue;
  }
  let a=clean(name.startsWith('map')?mapProjection(old):clone(old),'',name),b=clean(clone(current),'',name);
  if(name.startsWith('map')){
     // Latest non-null rent is computed independently from the immutable v3
     // corpus, without importing the v6 reader/writer or changing the golden.
    const af=a.body.items.find(layer=>layer.kind==='entities')?.features||[],bf=b.body.items.find(layer=>layer.kind==='entities')?.features||[];
    assert.deepEqual(bf.map(o=>o.subjectId),af.map(o=>o.subjectId),`${name} feature membership/order`);independentAssertions++;
     for(let i=0;i<af.length;i++)if(af[i].data.rent!==bf[i].data.rent){assert.equal(bf[i].data.rent,sourceRents.get(bf[i].subjectId)?.value,`${name} ${bf[i].subjectId} latest corpus rent`);independentAssertions++;af[i].data.rent='<independent-rent>';bf[i].data.rent='<independent-rent>';}
  }
  const differences=diff(a,b,name);unexpected.push(...differences);summary.push({endpoint:name,rawIdentical,expectedDifference:!rawIdentical,rule:!rawIdentical?'schema compatibility translations':'unchanged',unexpected:differences.length});
  // Ordering and values are never covered by an ID translation.
  if(name.startsWith('ranking.')){assert.deepEqual(current.body.items.map(row=>[row.id,row.rank,row.value]),old.body.items.map(row=>[row.id,row.rank,row.value]),`${name} rank/value/order`);independentAssertions++;}
  if(name==='land-values'){assert.deepEqual(current.body,old.body);independentAssertions++;}
  if(['citizens.all','households.all','buildings','companies','roads','districts','transport','businesses','search'].includes(name)){assert.deepEqual(current.body.items.map(row=>row.id),old.body.items.map(row=>row.id),`${name} membership/order`);independentAssertions++;}
  if(name==='overview'){assert.deepEqual(current.body.data.counts,old.body.data.counts);assert.deepEqual(current.body.data.sampling,old.body.data.sampling);independentAssertions+=2;}
}
const report={endpoints:summary.length,identical:summary.filter(row=>row.rawIdentical).length,expectedDifferences:summary.filter(row=>!row.rawIdentical&&!row.unexpected).length,unexpectedEndpoints:summary.filter(row=>row.unexpected).length,unexpectedFields:unexpected.length,independentAssertions,summary,unexpected};
console.log(JSON.stringify(report,null,2));if(opt.out)fs.writeFileSync(opt.out,JSON.stringify(report,null,2));if(unexpected.length)process.exitCode=1;
