import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { canonical } from './write-utils.js';
import { codeForKind, codeForRelation, availability as availabilityCodes } from './codes.js';
import { codeForKind as kindCode, nameForKind } from './codes.js';
import { splitObject, valueRow, conditionMask } from './values.js';
import { city, timeline, session, subject, capture, scan } from './keys.js';
import { id, now, parse, fail, transaction, statements } from '../services/common.js';

const digestBytes = payload => createHash('sha256').update(JSON.stringify(payload)).digest().subarray(0,16);
const digestInt = bytes => bytes.readBigInt64BE(0);
const stableDigest = json => digestInt(createHash('sha256').update(json).digest());
const withoutNews = payload => {
  if (!payload.events?.some(event => event.sourceKind !== 'game_chirp')) return payload;
  const events = payload.events.filter(event => event.sourceKind === 'game_chirp');
  const empty = !(events.length || payload.objects.length || payload.metrics.length || payload.layers?.length);
  return { ...payload, events, quality: empty ? { ...payload.quality, emptyDomain: true } : payload.quality };
};
const publicCapture = row => row && ({ ...row, captureId: row.capture_key, captureStatus: row.complete ? 'complete' : 'staging', status: row.complete ? 'complete' : 'staging' });
const connections=new WeakMap();
function writeConnection(db){let wrapper=connections.get(db);if(!wrapper){const prepare=statements(db);wrapper={prepare,exec:db.exec.bind(db)};connections.set(db,wrapper);}return wrapper;}

function ensureScan(db, p, q, timelineRow, sessionRow) {
  if (!q?.scanId || !Number.isSafeInteger(q.processed) || !Number.isSafeInteger(q.total)) return null;
  const previous=scan(db,q.scanId);
  if(previous&&(previous.timeline!==timelineRow.id||previous.session!==sessionRow.id||previous.domain!==(q.domain||p.kind)))fail('扫描不能跨会话或领域合并',409);
  db.prepare(`INSERT INTO scans(scan_key,timeline,session,domain,total,processed,complete,frame_start,frame_end,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(scan_key) DO UPDATE SET total=excluded.total,processed=MAX(scans.processed,excluded.processed),complete=MAX(scans.complete,excluded.complete),frame_end=MAX(scans.frame_end,excluded.frame_end),updated_at=excluded.updated_at`)
    .run(q.scanId, timelineRow.id, sessionRow.id, q.domain || p.kind, q.total, q.processed, q.scanComplete && !q.lastReadError ? 1 : 0, p.frameStart, p.frameEnd, now());
  return scan(db, q.scanId);
}

function ensureState(db, subjectRow, stateJson) {
  const digest = stableDigest(stateJson);
  const rows = db.prepare('SELECT id,data_json FROM states WHERE subject=? AND digest=?').all(subjectRow.id, digest);
  const existing = rows.find(row => row.data_json === stateJson);
  if (existing) return existing.id;
  return Number(db.prepare('INSERT INTO states(subject,digest,data_json) VALUES(?,?,?)').run(subjectRow.id, digest, stateJson).lastInsertRowid);
}

function observe(db, subjectRow, stateId, frame, captureId, skeleton) {
  const latest = statements(db)('SELECT * FROM observations WHERE subject=? AND skeleton=? ORDER BY first_frame DESC,id DESC LIMIT 1').get(subjectRow.id, skeleton);
  if (latest && latest.state === stateId && frame >= latest.first_frame) {
    db.prepare('UPDATE observations SET last_frame=MAX(last_frame,?),last_capture=CASE WHEN ? >= last_frame THEN ? ELSE last_capture END,confirmations=confirmations+1 WHERE id=?').run(frame, frame, captureId, latest.id);
    return latest.id;
  }
  const previous = statements(db)('SELECT * FROM observations WHERE subject=? AND skeleton=? AND first_frame<=? ORDER BY first_frame DESC,id DESC LIMIT 1').get(subjectRow.id, skeleton, frame);
  if (!previous) return Number(db.prepare('INSERT INTO observations(subject,state,skeleton,first_frame,last_frame,first_capture,last_capture,confirmations) VALUES(?,?,?,?,?,?,?,1)').run(subjectRow.id,stateId,skeleton,frame,frame,captureId,captureId).lastInsertRowid);
  if (previous.state === stateId) {
    db.prepare('UPDATE observations SET last_frame=MAX(last_frame,?),last_capture=CASE WHEN ? >= last_frame THEN ? ELSE last_capture END,confirmations=confirmations+1 WHERE id=?').run(frame, frame, captureId, previous.id);
    return previous.id;
  }
  if (frame > previous.last_frame) return Number(db.prepare('INSERT INTO observations(subject,state,skeleton,first_frame,last_frame,first_capture,last_capture,confirmations) VALUES(?,?,?,?,?,?,?,1)').run(subjectRow.id,stateId,skeleton,frame,frame,captureId,captureId).lastInsertRowid);
  // An out-of-order observation inside an existing interval is represented by
  // three point/range records.  The old interval's first observation remains
  // authoritative for the unknown middle portion.
  db.prepare('UPDATE observations SET last_frame=?,last_capture=first_capture,confirmations=1 WHERE id=?').run(previous.first_frame, previous.id);
  const middle = Number(db.prepare('INSERT INTO observations(subject,state,skeleton,first_frame,last_frame,first_capture,last_capture,confirmations) VALUES(?,?,?,?,?,?,?,1)').run(subjectRow.id,stateId,skeleton,frame,frame,captureId,captureId).lastInsertRowid);
  if (previous.last_frame > frame) db.prepare('INSERT INTO observations(subject,state,skeleton,first_frame,last_frame,first_capture,last_capture,confirmations) VALUES(?,?,?,?,?,?,?,?)').run(subjectRow.id, previous.state, skeleton, previous.last_frame, previous.last_frame, previous.last_capture, previous.last_capture, Math.max(1,previous.confirmations-1));
  return middle;
}

function ensureName(db, subjectRow, object) {
  const name = object.name || { displayName: '名称待解析' };
  const previous = db.prepare('SELECT * FROM names WHERE subject=? ORDER BY revision DESC LIMIT 1').get(subjectRow.id);
  const address = name.address ?? null;
  if (previous && object.observedFrame < previous.observed_frame) return;
  const extras = { ...name };
  delete extras.displayName; delete extras.address; delete extras.nameSource;
  if (!previous || previous.name !== name.displayName || previous.address !== address || previous.source !== (name.nameSource || 'unresolved') || previous.data_json !== JSON.stringify(extras)) {
    db.prepare('INSERT INTO names(subject,revision,name,address,source,custom,observed_frame,data_json) VALUES(?,?,?,?,?,?,?,?)').run(subjectRow.id,(previous?.revision || 0)+1,name.displayName || '名称待解析',address,name.nameSource || 'unresolved',name.customName ? 1 : 0,object.observedFrame,JSON.stringify(extras));
  }
}

function subjectFor(db, key) { return subject(db, key); }

function storeObject(db, p, object, captureRow, timelineRow, sessionRow) {
  const expected = `${p.sessionId}:${object.entityRef.index}:${object.entityRef.version}`;
  if (object.subjectId !== expected) fail('主体键必须等于 entityRef.sessionId:index:version', 422);
  let row = subjectFor(db, object.subjectId);
  const kind = kindCode(object.kind);
  if (!kind) fail('无效主体种类');
  if (row && (row.timeline !== timelineRow.id || row.kind !== kind)) fail('档案不能跨时间线自动合并', 409);
  const existed = Boolean(row);
  if (existed && object.quality?.reason === 'related_identity') { db.prepare('UPDATE subjects SET last_seen=MAX(last_seen,?) WHERE id=?').run(object.observedFrame,row.id); return row; }
  if (!row) {
    row=db.prepare('INSERT INTO subjects(subject_key,timeline,session,entity_index,entity_version,kind,current_name,status,first_seen,last_seen) VALUES(?,?,?,?,?,?,?,?,?,?) RETURNING *').get(object.subjectId,timelineRow.id,sessionRow.id,object.entityRef.index,object.entityRef.version,kind,object.name?.displayName || '名称待解析',object.status || 'observed',object.observedFrame,object.observedFrame);
  } else {
    db.prepare('UPDATE subjects SET current_name=CASE WHEN ?>=last_seen THEN ? ELSE current_name END,status=CASE WHEN ?>=last_seen THEN ? ELSE status END,last_seen=MAX(last_seen,?) WHERE id=?').run(object.observedFrame,object.name?.displayName || '名称待解析',object.observedFrame,object.status || 'observed',object.observedFrame,row.id);
    row={...row,last_seen:Math.max(row.last_seen,object.observedFrame)};
  }
  ensureName(db, row, object);
  const split = splitObject(object);
  const stateId = ensureState(db, row, split.state);
  observe(db, row, stateId, object.observedFrame, captureRow.id, object.quality?.reason === 'related_identity' ? 1 : 0);
  const insertValue = record => {
    if (!record) return;
    const placeholders = record.columns.map(() => '?').join(',');
    db.prepare(`INSERT INTO ${record.table}(${record.columns.join(',')}) VALUES(${placeholders}) ON CONFLICT(subject,frame) DO UPDATE SET ${record.columns.slice(2).map(column => `${column}=COALESCE(excluded.${column},${record.table}.${column})`).join(',')}`).run(...record.values);
  };
  insertValue(valueRow(object.kind, row.id, object.observedFrame, captureRow.id, split.values));
  if (split.tenancy) {
    const tenancy = { ...split.tenancy };
    insertValue(valueRow('tenancy', row.id, split.tenancyFrame, captureRow.id, tenancy));
  }
  const scanRow = scan(db, p.quality?.scanId);
  if (scanRow && object.sampling?.selected && object.quality?.reason !== 'related_identity') db.prepare('INSERT INTO sample_members(scan,subject,first_frame,probability,metadata_json) VALUES(?,?,?,?,?) ON CONFLICT(scan,subject) DO UPDATE SET first_frame=MIN(first_frame,excluded.first_frame),probability=excluded.probability,metadata_json=excluded.metadata_json').run(scanRow.id,row.id,object.observedFrame,object.sampling.probability,JSON.stringify({ ...object.sampling, firstObservedFrame: object.observedFrame }));
  return row;
}

function storeRelations(db, p, captureRow, timelineRow) {
  const relationFrames=new Map();
  const newerRelations=(row,frame)=>{
    if(row.last_seen<=frame)return false;
    // v4 rental rows update identity/rent independently. A newer rental must
    // not suppress the first detailed building's address/district relationships.
    // Retain the established v3 ordering rule for unchanged legacy inputs.
    if(p.schemaVersion!==4||row.kind!==kindCode('building'))return true;
    if(!relationFrames.has(row.id))relationFrames.set(row.id,db.prepare("SELECT MAX(o.last_frame) frame FROM observations o JOIN states st ON st.id=o.state WHERE o.subject=? AND o.skeleton=0 AND json_extract(st.data_json,'$.relationsComplete')=1").get(row.id).frame??-1);
    return relationFrames.get(row.id)>frame;
  };
  for (const relation of p.relations || []) {
    const from = subjectFor(db, relation.fromSubjectId), to = subjectFor(db, relation.toSubjectId), type = codeForRelation(relation.relationType);
    if (!from || !to || from.timeline !== timelineRow.id || to.timeline !== timelineRow.id) fail('关系引用未知对象', 422);
    const frame = relation.observedFrame ?? p.frameEnd;
    if(newerRelations(from,frame))continue;
    const active = db.prepare('SELECT * FROM links WHERE src=? AND dst=? AND type=? AND valid_to IS NULL').get(from.id,to.id,type);
    if (!active) db.prepare('INSERT OR IGNORE INTO links(src,dst,type,valid_from,valid_to,capture) VALUES(?,?,?,?,NULL,?)').run(from.id,to.id,type,frame,captureRow.id);
  }
  for (const object of p.objects || []) if (object.relationsComplete&&object.quality?.reason!=='related_identity') {
    const from = subjectFor(db, object.subjectId); if (!from) continue;
    if(newerRelations(from,object.observedFrame))continue;
    const current = new Set((p.relations || []).filter(r => r.fromSubjectId === object.subjectId).map(r => `${r.toSubjectId}:${r.relationType}`));
    const active = db.prepare('SELECT l.*,d.subject_key dst_key FROM links l JOIN subjects d ON d.id=l.dst WHERE l.src=? AND l.valid_to IS NULL').all(from.id);
      for (const row of active) if (!current.has(`${row.dst_key}:${Object.entries({ household_member:1,lives_at:2,rents:3,works_for:4,works_at:5,studies_at:6,located_in:7,address_on:8,mentioned_in:9 }).find(([,code])=>code===row.type)?.[0]}`)) db.prepare('UPDATE links SET valid_to=? WHERE id=?').run(object.observedFrame,row.id);
  }
}

function storeMetrics(db, p, captureRow) {
  for (const metric of p.metrics || []) {
    const parameter = String(metric.parameter ?? '');
    const evidence = metric.evidenceId === `${p.captureId}:${metric.metricKey}:${parameter}` ? null : metric.evidenceId;
    if(evidence&&db.prepare('SELECT 1 FROM metric_values WHERE evidence=?').get(evidence))fail('指标证据已被其他观测使用',422);
    if(db.prepare('SELECT 1 FROM metric_values v JOIN metric_series s ON s.id=v.series WHERE v.capture=? AND s.metric_key=? AND s.parameter=?').get(captureRow.id,metric.metricKey,parameter))fail('同一批次指标不能重复',422);
    db.prepare(`INSERT INTO metric_series(metric_key,parameter,unit,period,semantic,definition_json) VALUES(?,?,?,?,?,?) ON CONFLICT(metric_key,parameter,unit,period,semantic) DO UPDATE SET definition_json=excluded.definition_json`).run(metric.metricKey,parameter,metric.unit,metric.period,metric.semantic,JSON.stringify({ ...metric, value: undefined, rawValue: undefined, evidenceId: undefined }));
    const series = db.prepare('SELECT id FROM metric_series WHERE metric_key=? AND parameter=? AND unit=? AND period=? AND semantic=?').get(metric.metricKey,parameter,metric.unit,metric.period,metric.semantic);
    let raw = metric.rawValue == null ? null : String(metric.rawValue);
    let value = typeof metric.value === 'number' ? metric.value : null;
    if (value == null && raw != null && /^-?(?:\d+\.?\d*|\.\d+)$/.test(raw)) { const n = Number(raw); if (Number.isFinite(n)&&String(n)===raw&&(Number.isSafeInteger(n) || !Number.isInteger(n))) value = n; }
    if(raw!=null&&value!=null&&String(value)===raw)raw=null;
    const sampleKey = Number.isSafeInteger(metric.sampleKey) ? metric.sampleKey : null;
    db.prepare('INSERT OR REPLACE INTO metric_values(capture,series,value,raw,availability,frame,sample_key,evidence) VALUES(?,?,?,?,?,?,?,?)').run(captureRow.id,series.id,value,raw,availabilityCodes[metric.availability] || 2,metric.observedAt.frame,sampleKey,evidence);
  }
}

function storeLayers(db, p, captureRow, timelineRow) {
  for (const layer of p.layers || []) db.prepare('INSERT OR REPLACE INTO grids(layer_key,timeline,capture,kind,observed_frame,data_json) VALUES(?,?,?,?,?,?)').run(layer.id,timelineRow.id,captureRow.id,layer.kind,p.frameEnd,JSON.stringify(layer));
}

function storeEvents(db, p) {
  for (const event of p.events || []) if (event.sourceKind === 'game_chirp') db.prepare('INSERT INTO source_chirps(id,session_id,timeline_id,sender_id,created_frame,detected_frame,raw_text,text_status,data_json) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET raw_text=COALESCE(excluded.raw_text,source_chirps.raw_text),text_status=excluded.text_status,data_json=excluded.data_json').run(event.sourceEventId,p.sessionId,p.timelineId,event.senderId || null,event.createdFrame ?? null,event.detectedFrame,event.rawText || null,event.textStatus || 'unresolved',JSON.stringify({ ...event, gameDate: p.gameDate }));
}

export function captureStatus(db, captureKey, sessionKey) {
  const row = db.prepare('SELECT c.*,s.session_key FROM captures c JOIN sessions s ON s.id=c.session WHERE c.capture_key=? AND s.session_key=?').get(captureKey,sessionKey);
  if (!row) fail('采集批次不存在',404);
  const parts = db.prepare('SELECT part FROM capture_parts WHERE capture=? ORDER BY part').all(row.id).map(item => item.part);
  return { captureId: captureKey, captureStatus: row.complete ? 'complete' : 'staging', receivedParts: parts, nextExpectedPart: Array.from({ length: row.part_count }, (_, index) => index).find(index => !parts.includes(index)) ?? null };
}

export function ingestCapture(db, payload, identity) {
  db=writeConnection(db);
  const p = withoutNews(payload), sessionRow = session(db,p.sessionId), timelineRow = timeline(db,p.timelineId);
  if (!sessionRow || !timelineRow || sessionRow.timeline !== timelineRow.id || sessionRow.session_key !== p.sessionId) fail('会话与城市时间线不匹配',409,'identity_conflict');
  if(p!==payload&&p.kind==='events'&&p.partCount===1&&!p.events.length&&!p.objects.length&&!p.metrics.length&&!p.layers?.length&&!p.tenancy?.length)return{accepted:true,discarded:true,reason:'城市新闻已停用',captureId:p.captureId,captureStatus:'complete',receivedParts:[p.partIndex],nextExpectedPart:null};
  const digest = digestBytes(p), raw = JSON.stringify(p);
  let completed = false;
  const result = transaction(db, () => {
    const old = capture(db,p.captureId);
    // Keep the two identities as independent indexed lookups. An OR spanning
    // capture_parts and captures makes SQLite scan every prior part per insert.
    const existingPart = db.prepare('SELECT cp.*,c.capture_key FROM capture_parts cp JOIN captures c ON c.id=cp.capture WHERE cp.message_key=?').get(p.messageId)
      || (old&&db.prepare('SELECT cp.*,? capture_key FROM capture_parts cp WHERE cp.capture=? AND cp.part=?').get(p.captureId,old.id,p.partIndex));
    if (existingPart) {
      if (Buffer.from(existingPart.digest).compare(digest) !== 0 || existingPart.capture_key !== p.captureId || existingPart.part !== p.partIndex) fail('重复消息的内容不同',409,'idempotency_conflict');
      return { accepted: true, duplicate: true, ...captureStatus(db,p.captureId,p.sessionId) };
    }
    if (old && (old.session !== sessionRow.id || old.part_count !== p.partCount || old.kind !== p.kind || old.game_date !== p.gameDate || old.frame_start !== p.frameStart)) fail('分块元数据冲突',409);
    const scanRow = ensureScan(db,p,p.quality?{...p.quality,processed:0,scanComplete:false}:null,timelineRow,sessionRow);
    const captureRow = old || (db.prepare('INSERT INTO captures(capture_key,session,timeline,kind,domain,scan,game_date,game_time,frame_start,frame_end,part_count,complete,quality_json,collected_at,bytes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *').get(p.captureId,sessionRow.id,timelineRow.id,p.kind,p.quality?.domain || null,scanRow?.id || null,p.gameDate,p.gameTime,p.frameStart,p.frameEnd,p.partCount,0,JSON.stringify(p.quality || {}),p.collectedAtUtc,0));
    db.prepare('INSERT INTO capture_parts(capture,part,message_key,digest,payload,received_at) VALUES(?,?,?,?,?,?)').run(captureRow.id,p.partIndex,p.messageId,digest,gzipSync(raw),now());
    db.prepare('UPDATE captures SET frame_end=MAX(frame_end,?),bytes=bytes+? WHERE id=?').run(p.frameEnd,Buffer.byteLength(raw),captureRow.id);
    const count = db.prepare('SELECT COUNT(*) n FROM capture_parts WHERE capture=?').get(captureRow.id).n;
    if (count === p.partCount) {
      const parts = p.partCount===1?[p]:[];
      for (let index=0; p.partCount>1&&index<p.partCount; index++) {
        const part = db.prepare('SELECT payload FROM capture_parts WHERE capture=? AND part=?').get(captureRow.id,index);
        parts.push(index===p.partIndex?p:parse(gunzipSync(part.payload).toString()));
      }
      for (const part of parts) { for (const object of part.objects || []) storeObject(db,part,object,captureRow,timelineRow,sessionRow); }
      for(const part of parts)for(const tenancy of part.tenancy||[]){
        const object={subjectId:tenancy.subjectId,entityRef:tenancy.entityRef,kind:'building',name:tenancy.name||{displayName:'名称待解析'},observedFrame:tenancy.observedFrame,relationsComplete:false,data:{period:'unknown',unit:'game_raw'},quality:{availability:'partial',reason:'related_identity'}};
        if(typeof object.name==='string')object.name={displayName:object.name};
         const row=subjectFor(db,tenancy.subjectId)||storeObject(db,part,object,captureRow,timelineRow,sessionRow);
         if(row.timeline!==timelineRow.id||row.kind!==kindCode('building'))fail('租赁行只能引用本时间线建筑',409);
         // A late rental page can arrive after a NEWER building/chirp identity.
         // Existence alone does not establish identity at the earlier value frame.
         // Add only a historical skeleton, so history can merge every value frame
         // without inventing an earlier detailed building observation.
         if(!db.prepare('SELECT 1 FROM observations WHERE subject=? AND first_frame<=? LIMIT 1').get(row.id,tenancy.observedFrame)){
           observe(db,row,ensureState(db,row,splitObject(object).state),tenancy.observedFrame,captureRow.id,1);
         }
         // Names are an independent timeline too. Keep a new custom name/address
         // from a narrow rental row even when the building identity already exists;
         // never replace static detail, links, or a name from a later frame.
         if(tenancy.name!=null){
           ensureName(db,row,object);
           db.prepare('UPDATE subjects SET current_name=CASE WHEN ?>=last_seen THEN ? ELSE current_name END WHERE id=?').run(tenancy.observedFrame,object.name.displayName,row.id);
         }
        db.prepare('UPDATE subjects SET last_seen=MAX(last_seen,?) WHERE id=?').run(tenancy.observedFrame,row.id);
        const values={start_frame:tenancy.scanStartFrame??null,tenant_count:tenancy.tenantCount??null,renter_count:tenancy.renterCount??null,households:tenancy.households??null,rent:tenancy.rent??null,complete:tenancy.complete==null?null:Number(tenancy.complete)},record=valueRow('tenancy',row.id,tenancy.observedFrame,captureRow.id,values);
        if(record)db.prepare(`INSERT INTO ${record.table}(${record.columns.join(',')}) VALUES(${record.columns.map(()=>'?').join(',')}) ON CONFLICT(subject,frame) DO UPDATE SET ${record.columns.slice(2).map(column=>`${column}=COALESCE(excluded.${column},${record.table}.${column})`).join(',')}`).run(...record.values);
      }
      for (const part of parts) storeRelations(db,part,captureRow,timelineRow);
      for (const part of parts) { storeMetrics(db,part,captureRow); storeLayers(db,part,captureRow,timelineRow); storeEvents(db,part);ensureScan(db,part,part.quality,timelineRow,sessionRow); }
      let quality = {}; let partial = false; for (const part of parts) { quality = { ...quality, ...(part.quality || {}) }; partial ||= Boolean(part.quality?.lastReadError || part.quality?.availability === 'partial'); }
      if (partial) { quality.availability = 'partial'; quality.scanComplete = false; }
      db.prepare('UPDATE captures SET complete=1,quality_json=? WHERE id=?').run(JSON.stringify(quality),captureRow.id);
      db.prepare('UPDATE sessions SET last_capture_at=? WHERE id=?').run(now(),sessionRow.id);
      completed = true;
    }
    return { accepted: true, duplicate: false, ...captureStatus(db,p.captureId,p.sessionId) };
  });
  if (completed) identity.notify?.({ type:'capture', captureId:p.captureId, timelineId:p.timelineId, kind:p.kind, gameDate:p.gameDate });
  return result;
}
