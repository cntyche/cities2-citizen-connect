import { id, parse, statements } from './common.js';
import { buildingName } from '../public/js/locale.js';
import { subjectAt as readSubjectAt, metricRows,captureAt } from '../store/read.js';
import { observationSubject,metricEvidence,metricValue } from '../store/evidence.js';

export function subjectAt(db, subjectId, frame = Number.MAX_SAFE_INTEGER, timelineId) {
  return readSubjectAt(db, subjectId, frame, timelineId);
}

export function buildContext(db, { timelineId, sourceEventId, senderId, frame, detectedFrame, rawText, publicOnly = false }) {
  const author = senderId ? subjectAt(db, senderId, frame, timelineId) : null;
  const city=captureAt(db,timelineId,frame);
  const facts = [];
  if (rawText) facts.push({ evidenceId: `source:${sourceEventId}`, type: 'observed', field: 'rawText', value: rawText, visibility: 'public', frame });
  if (author) facts.push({ evidenceId: author.snapshotId, type: 'observed', subjectId: senderId, nameAtCapture: author.nameAtCapture, field: 'author', value: author.snapshot.data, visibility: publicOnly ? 'self' : 'mayor', frame: author.observedFrame });
  const related = author?.relations.map(r => subjectAt(db, r.to_id, frame, timelineId)).filter(Boolean) || [];
  if (!publicOnly) for (const object of related) facts.push({ evidenceId: object.snapshotId, type: 'observed', subjectId: object.id, nameAtCapture: object.nameAtCapture, field: object.kind, value: object.snapshot.data, visibility: 'mayor', frame: object.observedFrame });
  if(city)for(const metric of metricRows(db,timelineId,frame,{captureKey:city.capture_key,keys:['population','money','income','expense','residentialDemand','commercialDemand','industrialDemand','officeDemand','traffic.cityAverageTrafficFlow','population.AverageCitizenHappiness','population.AverageCitizenHealth','population.UnemploymentRate']}).filter(row=>row.parameter===''))facts.push({evidenceId:metric.evidence_id,type:'observed',field:metric.metric_key,value:metric.value??metric.raw_value,unit:metric.unit,period:metric.period,availability:metric.availability,visibility:'public',frame:metric.observed_frame});
  const missing = [...(!author ? ['author_snapshot_at_event'] : []), ...(!city ? ['city_snapshot_at_event'] : [])];
  // Discovery snapshots are explicitly later observations. They establish identity but
  // cannot be presented as the cause of an earlier chirp or as an event-time fact.
  if (!author && senderId && detectedFrame >= frame) {
    const observed = subjectAt(db, senderId, detectedFrame, timelineId);
    if (observed) facts.push({ evidenceId: observed.snapshotId, type: 'observed', subjectId: senderId, nameAtCapture: observed.nameAtCapture, field: 'identity_at_detection', value: { kind: observed.kind, name: observed.nameAtCapture }, visibility: 'public', frame: observed.observedFrame, timing: 'after_event_identity_only' });
  }
  const bundle = { id: id(), timelineId, sourceEventId, frame, facts, quality: { missing, contextTiming: 'nearest_observation', cityFrameGap: city ? frame - city.frame_end : null, authorFrameGap: author ? frame - author.observedFrame : null } };
  db.prepare('INSERT INTO context_bundles VALUES(?,?,?,?,?,?)').run(bundle.id, timelineId, sourceEventId, frame, JSON.stringify(referenceFacts(db,facts)), JSON.stringify(bundle.quality));
  return bundle;
}

export function commenterContext(db, post, citizen, frame) {
  const publicFacts = contextFacts(db,post.context_id).filter(f => f.visibility === 'public');
  const context = buildContext(db, { timelineId: post.timeline_id, sourceEventId: post.source_id, senderId: citizen.id, frame, publicOnly: true });
  // A commenter receives only the published text, their own observation and public city facts.
  const facts = [...context.facts.filter(f => f.visibility === 'self' || f.visibility === 'public'), ...publicFacts.filter(f => f.field === 'rawText')];
  db.prepare('UPDATE context_bundles SET facts_json=? WHERE id=?').run(JSON.stringify(referenceFacts(db,facts)), context.id);
  return { ...context, publishedPost: post.body, facts };
}

export function referenceFacts(db, facts) {
  return facts.map(fact => {
    const observationId = String(fact.evidenceId || '').match(/^obs:(\d+)$/)?.[1];
    const observation=observationId&&observationSubject(db,Number(observationId));
    if (observation) {
      const at = Number.isSafeInteger(fact.frame) ? fact.frame : Number.MAX_SAFE_INTEGER;
      const snapshot = subjectAt(db, observation.subject_key, at);
      if (snapshot && JSON.stringify(snapshot.snapshot.data) === JSON.stringify(fact.value)) { const {value,...rest}=fact; return {...rest,valueRef:{kind:'obs',id:Number(observationId),at}}; }
    }
    const metric=metricEvidence(db,fact.evidenceId);
    if (metric && (metric.value??metric.raw) === fact.value) { const {value,...rest}=fact;return {...rest,valueRef:{kind:'metric',capture:metric.capture,series:metric.series}}; }
    return fact;
  });
}

export function contextFacts(db, contextId) {
  const row=db.prepare('SELECT facts_json FROM context_bundles WHERE id=?').get(contextId);
  return parse(row?.facts_json,[]).map(fact=>{
    if (!fact.valueRef) return fact;
    const {valueRef,...rest}=fact;
    if(valueRef.kind==='obs'){const row=observationSubject(db,valueRef.id),snapshot=row&&subjectAt(db,row.subject_key,valueRef.at);return{...rest,value:snapshot?.snapshot.data??null};}
    const row=metricValue(db,valueRef.capture,valueRef.series);return {...rest,value:row?.value??row?.raw??null};
  });
}
