import { statements } from '../services/common.js';
export function observationSubject(db,id){return statements(db)('SELECT o.id,s.subject_key FROM observations o JOIN subjects s ON s.id=o.subject WHERE o.id=?').get(id);}
export function metricEvidence(db,evidenceId){return statements(db)("SELECT mv.value,mv.raw,mv.capture,mv.series FROM metric_values mv JOIN captures c ON c.id=mv.capture JOIN metric_series s ON s.id=mv.series WHERE COALESCE(mv.evidence,c.capture_key||':'||s.metric_key||':'||s.parameter)=?").get(evidenceId);}
export function metricValue(db,capture,series){return statements(db)('SELECT value,raw FROM metric_values WHERE capture=? AND series=?').get(capture,series);}
