import { statements } from '../services/common.js';
import { rentValue } from './values.js';
export function completeRents(db,timelineKey,frame){return statements(db)(`SELECT s.subject_key id,v.rent,v.frame FROM subjects s JOIN timelines t ON t.id=s.timeline JOIN tenancy_values v ON v.subject=s.id AND v.frame=(SELECT MAX(x.frame) FROM tenancy_values x WHERE x.subject=s.id AND x.frame<=? AND x.complete=1 AND x.rent IS NOT NULL) WHERE t.timeline_key=? AND s.kind=4`).all(frame,timelineKey).map(row=>({...row,rent:rentValue(row.rent)}));}
