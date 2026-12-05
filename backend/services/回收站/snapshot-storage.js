import { parse, statements } from './common.js';
import { sampleScan as readSampleScan, sampleSummary as readSampleSummary, usesHouseholdSampling as readUsesHouseholdSampling } from '../store/read.js';

const stable = value => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;

// Content is immutable; capture/frame references remain small and independently
// queryable so as-of reads and evidence never invent observation times.
export function storeSnapshot(db, p, object) {
  const prepare = statements(db);
  const state = structuredClone(object), observation = { observedFrame: object.observedFrame, observedGameTime: object.observedGameTime };
  delete state.observedFrame; delete state.observedGameTime;
  if (state.sampling?.scanId) { observation.sampling = { scanId: state.sampling.scanId }; delete state.sampling.scanId; }
  for (const field of ['tenantsObservedFrame','tenantsScanStartFrame']) if (state.data?.[field] !== undefined) {
    (observation.data ||= {})[field] = state.data[field]; delete state.data[field];
  }
  const json = JSON.stringify(stable(state));
  const previous = prepare('SELECT id FROM subject_states WHERE subject_id=? AND data_json=? ORDER BY id DESC LIMIT 1').get(object.subjectId,json);
  observation.stateRef = previous ? previous.id : Number(prepare('INSERT INTO subject_states(subject_id,data_json) VALUES(?,?)').run(object.subjectId,json).lastInsertRowid);
  prepare('INSERT INTO subject_snapshots VALUES(?,?,?,?,?,?) ON CONFLICT(capture_id,subject_id) DO UPDATE SET observed_frame=excluded.observed_frame,data_json=excluded.data_json').run(`${p.captureId}:${object.subjectId}`,p.captureId,object.subjectId,object.observedFrame,p.gameDate,JSON.stringify(observation));
  if (object.sampling?.selected && object.sampling.scanId===p.quality?.scanId && p.quality.domain==='household_sample' && object.quality?.reason!=='related_identity') {
    const prior=prepare('SELECT metadata_json FROM sampling_memberships WHERE scan_id=? AND subject_id=?').get(object.sampling.scanId,object.subjectId);
    prepare('INSERT OR REPLACE INTO sampling_memberships VALUES(?,?,?)').run(object.sampling.scanId,object.subjectId,JSON.stringify({...object.sampling,firstObservedFrame:Math.min(parse(prior?.metadata_json,{}).firstObservedFrame??object.observedFrame,object.observedFrame)}));
  }
}

export function sampleScan(db, timelineId, frame = Number.MAX_SAFE_INTEGER) {
  return readSampleScan(db,timelineId,frame);
}

export function usesHouseholdSampling(db,timelineId) {
  return readUsesHouseholdSampling(db,timelineId);
}

export function sampleSummary(db, timelineId, frame = Number.MAX_SAFE_INTEGER) {
  return readSampleSummary(db,timelineId,frame);
}
