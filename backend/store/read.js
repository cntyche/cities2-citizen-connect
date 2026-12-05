import { parse, statements, fail } from '../services/common.js';
import { buildingName } from '../public/js/locale.js';
import { kinds, kindNames, relationNames, availabilityNames } from './codes.js';
import { rentValue, conditionsFromMask, fieldsForKind, tableForKind } from './values.js';

export const MAX_FRAME = Number.MAX_SAFE_INTEGER;
const subjectReadScopes=new WeakMap();
// Synchronous, single-post transaction scope only: never survives a writer
// yield/ingest, date advance, or timeline change. Content reads these profiles
// without mutation; commenter scoring uses its separate collection profiles.
export function withSubjectReadScope(db,fn){
  if(subjectReadScopes.has(db))return fn();
  subjectReadScopes.set(db,new Map());
  try{return fn();}finally{subjectReadScopes.delete(db);}
}
const publicColumns = `s.subject_key id,c.city_key,t.timeline_key timeline_id,s.kind,s.current_name,s.status,s.first_seen,s.last_seen`;
export function subjectRecord(db,key) { return statements(db)(`SELECT ${publicColumns},s.id row_id,s.session,s.entity_index,s.entity_version FROM subjects s JOIN timelines t ON t.id=s.timeline JOIN cities c ON c.id=t.city WHERE s.subject_key=?`).get(key); }

// One indexed observation/name lookup per selected subject. Value tables and
// relations are fetched in sets below; no history is expanded for a collection.
export function subjectsAt(db,timelineKey,frame=MAX_FRAME,{kind,keys,cursor='',limit=MAX_FRAME,order='key',sampleId,relatedTo,relationType,where='',args=[],withRelations=true,withSampling=true}={}) {
  const prepare=statements(db), params=[frame,frame,frame,timelineKey];
  let filter='';
  if(kind){filter+=' AND s.kind=?';params.push(kinds[kind]);}
  if(keys){if(!keys.length)return[];filter+=` AND s.subject_key IN (${keys.map(()=>'?').join(',')})`;params.push(...keys);}
  if(cursor){filter+=' AND s.subject_key>?';params.push(cursor);}
  if(sampleId){filter+=' AND EXISTS(SELECT 1 FROM sample_members m JOIN scans sc ON sc.id=m.scan WHERE m.subject=s.id AND sc.scan_key=? AND m.first_frame<=?)';params.push(sampleId,frame);}
  if(relatedTo){filter+=' AND EXISTS(SELECT 1 FROM links l JOIN subjects dst ON dst.id=l.dst WHERE l.src=s.id AND dst.subject_key=? AND l.type=? AND l.valid_from<=? AND (l.valid_to IS NULL OR l.valid_to>?))';params.push(relatedTo,relationType,frame,frame);}
  if(where){filter+=` AND (${where})`;params.push(...args);}
  const rows=prepare(`SELECT ${publicColumns},s.id row_id,s.entity_index,s.entity_version,se.session_key,
    o.id obs_id,o.first_frame,o.last_frame,o.confirmations,o.skeleton,st.data_json,
    cf.game_date first_date,cf.game_time first_time,cl.game_date last_date,cl.game_time last_time,
    n.name,n.address,n.source,n.data_json name_json
    FROM subjects s JOIN timelines t ON t.id=s.timeline JOIN cities c ON c.id=t.city JOIN sessions se ON se.id=s.session
    JOIN observations o ON o.id=(SELECT b.id FROM observations b WHERE b.subject=s.id AND b.first_frame<=? ORDER BY b.skeleton,b.first_frame DESC,b.id DESC LIMIT 1)
    JOIN states st ON st.id=o.state JOIN captures cf ON cf.id=o.first_capture JOIN captures cl ON cl.id=o.last_capture
    LEFT JOIN names n ON n.subject=s.id AND n.revision=(SELECT MAX(x.revision) FROM names x WHERE x.subject=s.id AND x.observed_frame<=?)
     WHERE o.first_frame<=? AND t.timeline_key=? ${filter} ORDER BY ${order==='row'?'s.id':order==='custom'?"CASE WHEN json_extract(n.data_json,'$.customName') IS NULL THEN 1 ELSE 0 END,s.subject_key":'s.subject_key'} LIMIT ?`).all(...params,limit);
  return hydrate(db,rows,frame,{withRelations,withSampling});
}

function hydrate(db,rows,frame,{withRelations=true,withSampling=true}={}) {
  if(!rows.length)return[];
  const prepare=statements(db), byId=new Map(), result=[];
  for(const row of rows){
    const kind=kindNames[row.kind], atLast=row.last_frame<=frame, snapshot=snapshotFromRow(row,frame),name=snapshot.name,observedFrame=snapshot.observedFrame;
    const profile={id:row.id,city_key:row.city_key,timeline_id:row.timeline_id,kind,current_name:row.current_name,status:row.status,first_seen:row.first_seen,last_seen:row.last_seen,currentName:kind==='building'?name.displayName:row.current_name,nameAtCapture:name.displayName,snapshotId:`obs:${row.obs_id}`,observedFrame,observedDate:atLast?row.last_date:row.first_date,snapshot,relations:[]};
    Object.defineProperty(profile,'rawName',{value:row.name||row.current_name});
    byId.set(row.row_id,profile);result.push(profile);
  }
  const marks=rows.map(()=>'?').join(','), ids=rows.map(row=>row.row_id);
  for(const kind of new Set(rows.map(row=>kindNames[row.kind]))){
    const table=tableForKind(kind);if(!table)continue;
    const values=prepare(`SELECT v.* FROM ${table} v WHERE v.subject IN (${marks}) AND v.frame=(SELECT MAX(x.frame) FROM ${table} x WHERE x.subject=v.subject AND x.frame<=?)`).all(...ids,frame);
    for(const row of values)mergeValues(byId.get(row.subject).snapshot.data,row,kind);
  }
  const buildings=rows.filter(row=>row.kind===kinds.building).map(row=>row.row_id);
  if(buildings.length){const bm=buildings.map(()=>'?').join(',');
    // Rent is independently retained, while tenant counts follow the most recent
    // building or tenancy measurement. A geometry read cannot erase old rent.
    const rentals=prepare(`SELECT v.* FROM tenancy_values v WHERE v.subject IN (${bm}) AND v.frame=(SELECT MAX(x.frame) FROM tenancy_values x WHERE x.subject=v.subject AND x.frame<=? AND x.rent IS NOT NULL)`).all(...buildings,frame);
    for(const row of rentals)mergeRental(byId.get(row.subject).snapshot.data,row);
    const counts=prepare(`SELECT v.* FROM tenancy_values v WHERE v.subject IN (${bm}) AND v.frame=(SELECT MAX(x.frame) FROM tenancy_values x WHERE x.subject=v.subject AND x.frame<=?) AND v.frame>=COALESCE((SELECT MAX(b.frame) FROM building_values b WHERE b.subject=v.subject AND b.frame<=?),-1)`).all(...buildings,frame,frame);
    for(const row of counts)if(row.tenant_count!=null)byId.get(row.subject).snapshot.data.tenantCount=row.tenant_count;
  }
  const links=withRelations?prepare(`SELECT l.*,d.subject_key dst_key,d.kind dst_kind,d.current_name,n.name dst_name,c.capture_key FROM links l JOIN subjects d ON d.id=l.dst JOIN captures c ON c.id=l.capture LEFT JOIN names n ON n.subject=d.id AND n.revision=(SELECT MAX(x.revision) FROM names x WHERE x.subject=d.id AND x.observed_frame<=?) WHERE l.src IN (${marks}) AND l.valid_from<=? AND (l.valid_to IS NULL OR l.valid_to>?) ORDER BY l.id`).all(frame,...ids,frame,frame):[];
  for(const link of links)byId.get(link.src).relations.push({id:link.id,from_id:byId.get(link.src).id,to_id:link.dst_key,relation_type:relationNames[link.type],valid_from:link.valid_from,valid_to:link.valid_to,evidence_id:link.capture_key,kind:kindNames[link.dst_kind],current_name:link.current_name,nameAtCapture:link.dst_name||null});
  const members=withSampling?prepare(`SELECT m.*,sc.frame_start,sc.scan_key FROM sample_members m JOIN scans sc ON sc.id=m.scan WHERE m.subject IN (${marks}) AND m.first_frame<=? ORDER BY sc.frame_start,m.first_frame,sc.id`).all(...ids,frame):[];
  for(const member of members)mergeSampling(byId.get(member.subject).snapshot,member);
  return result;
}

function snapshotFromRow(row,frame){
  const state=parse(row.data_json,{}),kind=kindNames[row.kind],atLast=row.last_frame<=frame;
  const name={displayName:row.name||row.current_name,address:row.address??null,nameSource:row.source||'unresolved',...parse(row.name_json,{})};
  if(kind==='building')name.displayName=buildingName(name);
  return{subjectId:row.id,kind,entityRef:{sessionId:row.session_key,index:row.entity_index,version:row.entity_version},name,observedFrame:atLast?row.last_frame:row.first_frame,observedGameTime:atLast?row.last_time:row.first_time,status:state.status||'observed',relationsComplete:Boolean(state.relationsComplete),data:{...state.data},...(state.sampling?{sampling:{...state.sampling}}:{}),...(state.quality?{quality:state.quality}:{})};
}
function mergeValues(data,row,kind){
  for(const[field,column]of Object.entries(fieldsForKind(kind)))if(row[column]!=null)data[field]=column==='rent'?rentValue(row[column]):row[column];
  if(kind==='building'){if(!Array.isArray(data.conditions)&&row.conditions!=null)data.conditions=conditionsFromMask(row.conditions);if(Array.isArray(data.conditions))data.issueCount=data.conditions.length;}
}
function mergeRental(data,row){
  data.rent=rentValue(row.rent);data.tenantsObservedFrame=row.frame;
  for(const[field,column]of Object.entries(fieldsForKind('tenancy')))if(field!=='tenantCount'&&row[column]!=null)data[field]=column==='rent'?rentValue(row[column]):column==='complete'?Boolean(row[column]):row[column];
}
function mergeSampling(snapshot,member){
  if(!snapshot.sampling?.selected)return;
  const metadata=parse(member.metadata_json,{});
  snapshot.sampling={...snapshot.sampling,...Object.fromEntries(['population','target'].filter(key=>metadata[key]!==undefined).map(key=>[key,metadata[key]])),probability:member.probability};
}

export function subjectAt(db,subjectKey,frame=MAX_FRAME,timelineKey) {
  const cache=subjectReadScopes.get(db),key=cache&&JSON.stringify([subjectKey,frame]);
  if(cache?.has(key)){const at=cache.get(key);return at&&(!timelineKey||at.timeline_id===timelineKey)?at:null;}
  const row=subjectRecord(db,subjectKey);if(!row||(timelineKey&&row.timeline_id!==timelineKey))return null;
  const at=subjectsAt(db,row.timeline_id,frame,{keys:[subjectKey],limit:1})[0]||null;
  cache?.set(key,at);return at;
}
export function subjectRowsAt(db,timelineKey,kind,frame=MAX_FRAME){return subjectsAt(db,timelineKey,frame,{kind});}
export function countsAt(db,timelineKey,frame=MAX_FRAME){return statements(db)(`SELECT s.kind,COUNT(*) count,SUM(1-o.skeleton) detailed FROM subjects s JOIN timelines t ON t.id=s.timeline JOIN observations o ON o.id=(SELECT b.id FROM observations b WHERE b.subject=s.id AND b.first_frame<=? ORDER BY b.skeleton,b.first_frame DESC,b.id DESC LIMIT 1) WHERE t.timeline_key=? GROUP BY s.kind`).all(frame,timelineKey).map(row=>({...row,kind:kindNames[row.kind]})).sort((a,b)=>a.kind.localeCompare(b.kind));}
export function sampleScan(db,timelineKey,frame=MAX_FRAME){
  const row=statements(db)(`SELECT c.*,sc.scan_key FROM captures c JOIN timelines t ON t.id=c.timeline JOIN scans sc ON sc.id=c.scan WHERE t.timeline_key=? AND c.domain='household_sample' AND c.complete=1 AND c.frame_end<=? ORDER BY c.frame_end DESC,c.id DESC LIMIT 1`).get(timelineKey,frame);
  if(!row)return null;const quality=parse(row.quality_json,{});return{id:row.scan_key,scan_id:row.scan,timeline_id:timelineKey,frame_start:row.frame_start,frame_end:row.frame_end,complete:quality.scanComplete&&quality.availability!=='partial'?1:0,quality};
}
export function usesHouseholdSampling(db,timelineKey){return Boolean(statements(db)(`SELECT 1 FROM sessions s JOIN timelines t ON t.id=s.timeline WHERE t.timeline_key=? AND json_extract(s.capabilities_json,'$.citizenSampling')='household-v1' LIMIT 1`).get(timelineKey));}
export function sampleSummary(db,timelineKey,frame=MAX_FRAME){const scan=sampleScan(db,timelineKey,frame);if(!scan)return{scope:'observed_objects',reason:'等待按家庭抽样；旧档案不视为随机样本'};const q=scan.quality,counts=statements(db)('SELECT s.kind,COUNT(*) count FROM sample_members m JOIN subjects s ON s.id=m.subject WHERE m.scan=? AND m.first_frame<=? GROUP BY s.kind').all(scan.scan_id,frame).map(row=>({...row,kind:kindNames[row.kind]}));return{scope:'sample_households',availability:scan.complete?'available':'partial',scanId:scan.id,complete:Boolean(scan.complete),populationHouseholds:q.populationHouseholds,selectedHouseholds:q.selectedHouseholds,detailedHouseholds:counts.find(row=>row.kind==='household')?.count??0,detailedCitizens:counts.find(row=>row.kind==='citizen')?.count??0,counts,reason:'按家庭分层随机抽样，比例见采集设置（默认多户楼2%、单户住宅按区10%，均向上取整）；额外采集不计入随机样本。'};}

export function captureAt(db,timelineKey,frame=MAX_FRAME,{kind='city',date}={}) {return statements(db)(`SELECT c.capture_key,se.session_key session_id,t.timeline_key timeline_id,c.kind,c.game_date,c.game_time,c.frame_start,c.frame_end,c.part_count,CASE c.complete WHEN 1 THEN 'complete' ELSE 'staging' END status,c.quality_json,c.collected_at,c.bytes,c.id row_id,c.scan,c.domain FROM captures c JOIN timelines t ON t.id=c.timeline JOIN sessions se ON se.id=c.session WHERE t.timeline_key=? AND c.kind=? AND c.complete=1 AND c.frame_end<=? ${date?'AND c.game_date=?':''} ORDER BY c.frame_end DESC,c.id DESC LIMIT 1`).get(timelineKey,kind,frame,...(date?[date]:[]));}
export function metricRows(db,timelineKey,frame=MAX_FRAME,{captureKey,date,keys,scopeId,from,to,cursor,limit}={}){
  const args=[timelineKey,frame];let filter='';
  if(captureKey){filter+=' AND c.capture_key=?';args.push(captureKey);}if(date){filter+=' AND c.game_date=?';args.push(date);}
  if(keys?.length){filter+=` AND ms.metric_key IN (${keys.map(()=>'?').join(',')})`;args.push(...keys);}if(scopeId){filter+=' AND city.city_key=?';args.push(scopeId);}
  if(from){filter+=' AND c.game_date>=?';args.push(from);}if(to){filter+=' AND c.game_date<=?';args.push(to);}
  if(cursor){const parts=cursor.split('.').map(Number);if(parts.length!==2||parts.some(n=>!Number.isSafeInteger(n)||n<0))fail('无效指标游标');filter+=' AND (mv.capture>? OR (mv.capture=? AND mv.series>?))';args.push(parts[0],...parts);}
  const rows=statements(db)(`SELECT mv.*,ms.metric_key,ms.parameter,ms.unit,ms.period,ms.semantic,ms.definition_json,c.capture_key,t.timeline_key,city.city_key,c.game_date,c.game_time FROM metric_values mv JOIN metric_series ms ON ms.id=mv.series JOIN captures c ON c.id=mv.capture JOIN timelines t ON t.id=c.timeline JOIN cities city ON city.id=t.city WHERE t.timeline_key=? AND c.complete=1 AND mv.frame<=? ${filter} ORDER BY ${date?'mv.frame,ms.metric_key,ms.parameter':captureKey?'ms.metric_key,ms.parameter':'mv.capture,mv.series'} ${limit?'LIMIT ?':''}`).all(...args,...(limit?[limit]:[]));
  return rows.map(row=>({id:`${row.capture}.${row.series}`,capture_id:row.capture_key,timeline_id:row.timeline_key,scope_id:row.city_key,metric_key:row.metric_key,parameter:row.parameter,value:row.value,raw_value:row.raw??(row.value==null?null:String(row.value)),unit:row.unit,period:row.period,semantic:row.semantic,availability:availabilityNames[row.availability],observed_frame:row.frame,evidence_id:row.evidence||`${row.capture_key}:${row.metric_key}:${row.parameter}`,capture:row.capture,series:row.series,sample_key:row.sample_key,definition:parse(row.definition_json,{}),game_date:row.game_date,game_time:row.game_time}));
}
export const metricApi = row => ({id:row.id,...row.definition,value:row.value,rawValue:row.raw_value==null?row.value:row.value!=null&&String(row.value)===row.raw_value?row.value:row.raw_value,evidenceId:row.evidence_id,availability:row.availability,observedAt:{...row.definition.observedAt,frame:row.observed_frame},gameDate:row.game_date,gameTime:row.game_time});
export function gridsAt(db,timelineKey,frame=MAX_FRAME){return statements(db)('SELECT g.layer_key id,g.kind,g.observed_frame,g.data_json FROM grids g JOIN timelines t ON t.id=g.timeline WHERE t.timeline_key=? AND g.observed_frame<=? ORDER BY g.observed_frame DESC,g.id ASC').all(timelineKey,frame);}
export function sampleMembers(db,scanKey,frame=MAX_FRAME){return statements(db)('SELECT s.subject_key id,m.probability,m.metadata_json FROM sample_members m JOIN subjects s ON s.id=m.subject JOIN scans sc ON sc.id=m.scan WHERE sc.scan_key=? AND m.first_frame<=?').all(scanKey,frame);}
export function history(db,subjectKey,timelineKey,frame,limit,cursor){
  const subject=subjectRecord(db,subjectKey);
  if(!subject||subject.timeline_id!==timelineKey)return[];
  let after=null;
  if(cursor){try{after=JSON.parse(Buffer.from(cursor,'base64url').toString());if(!Number.isSafeInteger(after.frame)||!Number.isSafeInteger(after.seq))throw new Error();}catch{fail('无效历史游标');}}
  const kind=kindNames[subject.kind],table=tableForKind(kind),unions=['SELECT first_frame frame FROM observations WHERE subject=?'],args=[subject.row_id];
  for(const name of [table,...(kind==='building'?['tenancy_values']:[])].filter(Boolean)){unions.push(`SELECT frame FROM ${name} WHERE subject=?`);args.push(subject.row_id);}
  // Districts have no value table: with only one SELECT there is no UNION to
  // remove equal skeleton/detail start frames, so DISTINCT must be explicit.
  const rows=statements(db)(`SELECT DISTINCT frame FROM (${unions.join(' UNION ')}) WHERE frame<=? ${after?'AND frame<?':''} ORDER BY frame DESC LIMIT ?`).all(...args,frame,...(after?[after.frame]:[]),limit+1);
  if(!rows.length)return[];
  // Only expand this bounded page of frames. Each table uses the same indexed
  // as-of lookup as subjectAt, but one SQL call serves every requested frame.
  const prepare=statements(db),frames=JSON.stringify(rows.map(row=>row.frame)),id=subject.row_id;
  const observations=prepare(`SELECT f.value requested_frame,s.subject_key id,s.kind,s.current_name,s.entity_index,s.entity_version,se.session_key,
    o.first_frame,o.last_frame,o.confirmations,st.data_json,cf.game_date first_date,cf.game_time first_time,cl.game_date last_date,cl.game_time last_time,
    n.name,n.address,n.source,n.data_json name_json
    FROM json_each(?) f JOIN subjects s ON s.id=? JOIN sessions se ON se.id=s.session
    JOIN observations o ON o.id=(SELECT b.id FROM observations b WHERE b.subject=s.id AND b.first_frame<=f.value ORDER BY b.skeleton,b.first_frame DESC,b.id DESC LIMIT 1)
    JOIN states st ON st.id=o.state JOIN captures cf ON cf.id=o.first_capture JOIN captures cl ON cl.id=o.last_capture
    LEFT JOIN names n ON n.subject=s.id AND n.revision=(SELECT MAX(x.revision) FROM names x WHERE x.subject=s.id AND x.observed_frame<=f.value)
    ORDER BY f.value DESC`).all(frames,id);
  const result=observations.map(row=>({sequence:row.requested_frame,observed_frame:row.requested_frame,game_date:row.last_frame<=row.requested_frame?row.last_date:row.first_date,first_frame:row.first_frame,last_frame:row.last_frame,confirmations:row.confirmations,snapshot:snapshotFromRow(row,row.requested_frame)}));
  const byFrame=new Map(result.map(row=>[row.sequence,row.snapshot]));
  if(table)for(const row of prepare(`SELECT f.value requested_frame,v.* FROM json_each(?) f JOIN ${table} v ON v.subject=? AND v.frame=(SELECT MAX(x.frame) FROM ${table} x WHERE x.subject=v.subject AND x.frame<=f.value)`).all(frames,id))mergeValues(byFrame.get(row.requested_frame).data,row,kind);
  if(kind==='building'){
    for(const row of prepare(`SELECT f.value requested_frame,v.* FROM json_each(?) f JOIN tenancy_values v ON v.subject=? AND v.frame=(SELECT MAX(x.frame) FROM tenancy_values x WHERE x.subject=v.subject AND x.frame<=f.value AND x.rent IS NOT NULL)`).all(frames,id))mergeRental(byFrame.get(row.requested_frame).data,row);
    for(const row of prepare(`SELECT f.value requested_frame,v.tenant_count FROM json_each(?) f JOIN tenancy_values v ON v.subject=? AND v.frame=(SELECT MAX(x.frame) FROM tenancy_values x WHERE x.subject=v.subject AND x.frame<=f.value) AND v.frame>=COALESCE((SELECT MAX(b.frame) FROM building_values b WHERE b.subject=v.subject AND b.frame<=f.value),-1)`).all(frames,id))if(row.tenant_count!=null)byFrame.get(row.requested_frame).data.tenantCount=row.tenant_count;
  }
  // Membership order intentionally matches hydrate, including scan tie-breaks;
  // a later scan can never supply metadata to an earlier requested frame.
  for(const row of prepare(`SELECT f.value requested_frame,m.* FROM json_each(?) f JOIN sample_members m ON m.subject=? AND m.first_frame<=f.value JOIN scans sc ON sc.id=m.scan ORDER BY f.value DESC,sc.frame_start,m.first_frame,sc.id`).all(frames,id))mergeSampling(byFrame.get(row.requested_frame),row);
  return result;
}
export function namesAt(db,subjectKey,frame){return statements(db)('SELECT n.* FROM names n JOIN subjects s ON s.id=n.subject WHERE s.subject_key=? AND n.observed_frame<=? ORDER BY n.revision DESC').all(subjectKey,frame).map(({subject,custom,data_json,...row})=>({subject_id:subjectKey,...row,displayName:row.name,nameSource:row.source,...parse(data_json,{})}));}
