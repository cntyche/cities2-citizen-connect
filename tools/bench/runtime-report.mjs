// Copies source DB/WAL/SHM before opening. Scratch copies are always retained.
// --phases <ISO-time,ISO-time,...> splits windows by their measured_at timestamp.
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { options, scratch, copyDatabase } from './lib.mjs';
import { summarizeRuntime } from '../../backend/services/runtime-metrics.js';
import { runtimeFields } from '../../backend/store/runtime.js';

export function runtimeReport(db, phases = []) {
  const boundaries = phases.map(value => Date.parse(value)).sort((a, b) => a - b);
  if (boundaries.some(value => !Number.isFinite(value)) || phases.some(value => !/(Z|[+-]\d\d:\d\d)$/i.test(value))) throw new Error('phases 必须是带时区的有效 ISO 时间');
  const v6=Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='runtime_samples'").get());
  const samples=v6?db.prepare('SELECT r.*,s.session_key FROM runtime_samples r JOIN sessions s ON s.id=r.session ORDER BY r.measured_at,r.id').all().map(r=>({...JSON.parse(r.data_json),...Object.fromEntries(Object.entries(runtimeFields).filter(([,column])=>r[column]!=null).map(([field,column])=>[field,field==='enabled'?Boolean(r[column]):r[column]])),sessionId:r.session_key,measuredAt:r.measured_at})):db.prepare('SELECT session_id,measured_at,data_json FROM runtime_metrics ORDER BY measured_at,id').all().map(r=>({...JSON.parse(r.data_json),sessionId:r.session_id,measuredAt:r.measured_at}));
  const groups = new Map();
  for (const sample of samples) {
    const phase = boundaries.filter(boundary => Date.parse(sample.measuredAt) >= boundary).length;
    const enabled = sample.enabled === true ? 'on' : sample.enabled === false ? 'off' : 'legacy_unknown';
    const key = `${sample.sessionId}|${phase}|${enabled}`;
    if (!groups.has(key)) groups.set(key, { sessionId: sample.sessionId, phase, enabled, samples: [] });
    groups.get(key).samples.push(sample);
  }
  const scans = db.prepare(v6?`SELECT s.scan_key id,se.session_key session_id,t.timeline_key timeline_id,s.domain,s.total,s.processed,s.complete,s.frame_start,s.frame_end,s.updated_at,MIN(c.collected_at) firstPageAt,MAX(c.collected_at) lastPageAt,COUNT(c.capture_key) pages,MIN(json_extract(c.quality_json,'$.scanStartedAtUtc')) startedAt,MAX(json_extract(c.quality_json,'$.scanObservedAtUtc')) lastObservedAt,MAX(CASE WHEN json_extract(c.quality_json,'$.scanComplete')=1 THEN json_extract(c.quality_json,'$.scanObservedAtUtc') END) completedAt FROM scans s JOIN sessions se ON se.id=s.session JOIN timelines t ON t.id=s.timeline LEFT JOIN captures c ON c.scan=s.id GROUP BY s.id ORDER BY se.session_key,s.frame_start,s.domain`:`SELECT s.*,MIN(c.collected_at) firstPageAt,MAX(c.collected_at) lastPageAt,COUNT(c.capture_key) pages,
    MIN(json_extract(c.quality_json,'$.scanStartedAtUtc')) startedAt,
    MAX(json_extract(c.quality_json,'$.scanObservedAtUtc')) lastObservedAt,
    MAX(CASE WHEN json_extract(c.quality_json,'$.scanComplete')=1 THEN json_extract(c.quality_json,'$.scanObservedAtUtc') END) completedAt
    FROM collector_scans s LEFT JOIN captures c ON c.session_id=s.session_id AND json_extract(c.quality_json,'$.scanId')=s.id
    GROUP BY s.id ORDER BY s.session_id,s.frame_start,s.domain`).all();
  return { quantiles: 'frame-weighted window estimates; per-window histogram resolution 0.1ms; overflow bucket uses maximum',
    boundaries: boundaries.map(value => new Date(value).toISOString()),
    timing: 'scan frames are game frames; startedAt/completedAt come from 0.4.1 collector quality, unavailable for legacy scans; phase assignment uses heartbeat receipt, so boundary windows may be mixed',
    groups: [...groups.values()].map(({ samples: values, ...group }) => ({ ...group, mixedWindows: values.filter(s => s.enabledFrames > 0 && s.disabledFrames > 0).length, ...summarizeRuntime(values) })), scans };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const opt = options({ db: 'data/skyline.db' }), dir = scratch('runtime'); let db;
  try {
    db = new DatabaseSync(copyDatabase(opt.db, dir), { readOnly: true });
    console.log(JSON.stringify({ source: opt.db, scratch: dir, ...runtimeReport(db, opt.phases ? String(opt.phases).split(',') : []) }, null, 2));
  } finally { db?.close(); console.log('scratch kept:', dir); }
}
