import { validateEnvelope } from './contracts.js';
import { ingestCapture, captureStatus } from '../store/write.js';
export function createIngestion(db,identity,notify=()=>{}) {
  return { ingest(payload) { const p=validateEnvelope(payload); const s=identity.session(p.sessionId);if(!s||s.city_key!==p.cityKey||s.timeline_id!==p.timelineId)throw Object.assign(new Error('会话与城市时间线不匹配'),{status:409,code:'identity_conflict'});return ingestCapture(db,p,{notify}); }, status(captureId,sessionId){return captureStatus(db,captureId,sessionId);} };
}
