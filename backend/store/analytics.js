import { parse, statements } from '../services/common.js';
import { kinds } from './codes.js';
import { tableForKind,fieldsForKind,rentValue } from './values.js';
import { subjectsAt } from './read.js';

export function dayCaptures(db,timeline,date){return statements(db)(`SELECT c.* FROM captures c JOIN timelines t ON t.id=c.timeline WHERE t.timeline_key=? AND c.game_date=? AND c.kind='city' AND c.complete=1 ORDER BY c.frame_end,c.id`).all(timeline,date);}
export function laterDay(db,timeline,date){return Boolean(statements(db)(`SELECT 1 FROM captures c JOIN timelines t ON t.id=c.timeline WHERE t.timeline_key=? AND c.game_date>? AND c.kind='city' AND c.complete=1 LIMIT 1`).get(timeline,date));}
export function rankingCapture(db,timeline,kind,frame,sample){
  const prepare=statements(db),head=`SELECT c.*,sc.scan_key,sc.complete scan_complete,sc.frame_start scan_start,sc.frame_end scan_end FROM captures c JOIN timelines t ON t.id=c.timeline LEFT JOIN scans sc ON sc.id=c.scan WHERE t.timeline_key=? AND c.frame_end<=? AND c.complete=1`;
  if(sample)return prepare(`${head} AND c.scan=? ORDER BY c.frame_end DESC,c.id ASC LIMIT 1`).get(timeline,frame,sample);
  let rows=prepare(`${head} AND c.domain IN (${kind==='building'?'?,?':'?'}) ORDER BY c.frame_end DESC,c.id ASC LIMIT 100`).all(timeline,frame,kind,...(kind==='building'?['tenancy']:[]));
  if(!rows.length){const table=tableForKind(kind);rows=prepare(`${head} AND c.domain IS NULL AND (c.kind=? ${table?`OR EXISTS(SELECT 1 FROM ${table} v WHERE v.capture=c.id)`:''}) ORDER BY c.frame_end DESC,c.id ASC LIMIT 100`).all(timeline,frame,kind);}
  return rows.find(row=>row.domain===kind&&parse(row.quality_json)?.scanComplete)||rows[0];
}
export function scanRecord(db,timeline,domain,frame){return statements(db)('SELECT sc.*,sc.scan_key scan_key FROM scans sc JOIN timelines t ON t.id=sc.timeline WHERE t.timeline_key=? AND sc.domain=? AND sc.frame_end<=? ORDER BY sc.frame_end DESC,sc.id DESC LIMIT 1').get(timeline,domain,frame);}
export function rankValues(db,timeline,kind,field,frame,{capture,scan,completeRent=false}={}){
  let table=tableForKind(kind),column=fieldsForKind(kind)[field];if(kind==='building'&&field==='rent'){table='tenancy_values';column='rent';}if(kind==='building'&&field==='issueCount')column='conditions';if(!column||!table)return[];
  const filter=completeRent?'AND x.complete=1 AND x.rent IS NOT NULL':scan?'AND xc.scan=?':capture?'AND x.capture=?':'';
   const args=[frame,...(scan?[scan]:capture?[capture]:[]),timeline];
   if(kind==='building'&&field==='tenantCount'){
     const lookup=table=>`SELECT MAX(x.frame) FROM ${table} x JOIN captures xc ON xc.id=x.capture WHERE x.subject=s.id AND x.frame<=? AND x.tenant_count IS NOT NULL ${filter}`;
     const later='r.frame>=COALESCE(b.frame,-1)',parameters=[frame,...(scan?[scan]:capture?[capture]:[])];
     return statements(db)(`SELECT s.subject_key id,CASE WHEN ${later} THEN r.tenant_count ELSE b.tenant_count END value,CASE WHEN ${later} THEN r.frame ELSE b.frame END frame,CASE WHEN ${later} THEN r.capture ELSE b.capture END capture FROM subjects s JOIN timelines t ON t.id=s.timeline LEFT JOIN building_values b ON b.subject=s.id AND b.frame=(${lookup('building_values')}) LEFT JOIN tenancy_values r ON r.subject=s.id AND r.frame=(${lookup('tenancy_values')}) WHERE t.timeline_key=? AND s.kind=4 AND (b.frame IS NOT NULL OR r.frame IS NOT NULL)`).all(...parameters,...parameters,timeline);
   }
  return statements(db)(`SELECT s.subject_key id,v.${column} value,v.frame,v.capture FROM subjects s JOIN timelines t ON t.id=s.timeline JOIN ${table} v ON v.subject=s.id AND v.frame=(SELECT MAX(x.frame) FROM ${table} x JOIN captures xc ON xc.id=x.capture WHERE x.subject=s.id AND x.frame<=? ${filter}) WHERE t.timeline_key=? AND s.kind=${kinds[kind]}`).all(...args).map(row=>({...row,value:column==='rent'?rentValue(row.value):column==='conditions'&&row.value!=null?(row.value&1?1:0)+(row.value&2?1:0)+(row.value&4?1:0):row.value}));
}
export function landRows(db,timeline,frame,districtId){const filter=districtId?"AND json_extract(st.data_json,'$.data.districtId')=?":'';return statements(db)(`SELECT v.*,c.game_date,s.subject_key FROM (SELECT subject,frame,capture,land_value,NULL rent,NULL complete FROM building_values WHERE land_value IS NOT NULL UNION ALL SELECT subject,frame,capture,NULL land_value,rent,complete FROM tenancy_values WHERE rent IS NOT NULL UNION ALL SELECT subject,frame,capture,land_value,NULL rent,NULL complete FROM road_values WHERE land_value IS NOT NULL) v JOIN captures c ON c.id=v.capture JOIN timelines t ON t.id=c.timeline JOIN subjects s ON s.id=v.subject ${districtId?`JOIN observations o ON o.id=(SELECT b.id FROM observations b WHERE b.subject=s.id AND b.first_frame<=v.frame ORDER BY b.skeleton,b.first_frame DESC,b.id DESC LIMIT 1) JOIN states st ON st.id=o.state`:''} WHERE t.timeline_key=? AND c.complete=1 AND v.frame<=? ${filter} ORDER BY v.frame,c.id`).all(timeline,frame,...(districtId?[districtId]:[])).map(row=>({...row,rent:rentValue(row.rent)}));}
export function landGrids(db,timeline,frame){return statements(db)(`SELECT c.game_date,g.data_json FROM grids g JOIN captures c ON c.id=g.capture JOIN timelines t ON t.id=g.timeline WHERE t.timeline_key=? AND g.kind='land_value' AND g.observed_frame<=? ORDER BY g.observed_frame,g.id`).all(timeline,frame);}
