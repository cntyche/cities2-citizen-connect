import { id, now, parse, fail, transaction, statements } from '../services/common.js';
import { identifier } from '../services/contracts.js';
import { recordRuntime } from './runtime.js';

export function createIdentity(db, getSettings) {
  const prepare = statements(db);
  const session = key => {
    const row = prepare('SELECT s.*,t.timeline_key timeline_id,c.city_key FROM sessions s JOIN timelines t ON t.id=s.timeline JOIN cities c ON c.id=t.city WHERE s.session_key=?').get(key);
    return row && { ...row, session_key: row.session_key, timeline_id: row.timeline_id, city_key: row.city_key };
  };
  function hello(p) {
    if (!identifier(p.sessionId) || !Array.isArray(p.supportedSchemas) || !p.supportedSchemas.some(schema => schema === 3 || schema === 4)) fail('需要有效会话与 v3/v4 能力');
    if (p.saveIdentity != null && (typeof p.saveIdentity !== 'object' || !p.saveIdentity.value || !p.saveIdentity.source)) fail('存档标识必须注明已验证来源');
    let s = session(p.sessionId);
    if (!s) transaction(db, () => {
      const save = p.saveIdentity ? JSON.stringify(p.saveIdentity) : null;
       let city = save && prepare('SELECT * FROM cities WHERE save_identity=?').get(save);
       if (!city) {
         const cityKey = id();
         prepare('INSERT INTO cities(city_key,current_name,save_identity,identity_source,created_at) VALUES(?,?,?,?,?)').run(cityKey, p.cityName || '未命名城市', save, save ? 'verified_save' : 'unassociated_session', now());
         city = prepare('SELECT * FROM cities WHERE city_key=?').get(cityKey);
       }
       const previous = prepare('SELECT id FROM timelines WHERE city=? ORDER BY created_at DESC LIMIT 1').get(city.id);
       const timeline = id();
       prepare('INSERT INTO timelines(timeline_key,city,parent,fork_frame,reason,created_at) VALUES(?,?,?,?,?,?)').run(timeline, city.id, previous?.id || null, p.frameIndex ?? null, previous ? 'world_reload' : 'new_session', now());
       const timelineRow = prepare('SELECT id FROM timelines WHERE timeline_key=?').get(timeline);
       prepare('INSERT INTO sessions(session_key,timeline,capabilities_json,world_loaded,last_heartbeat,frame_index,info_json) VALUES(?,?,?,?,?,?,?)').run(p.sessionId, timelineRow.id, JSON.stringify(p.capabilities || {}), p.worldLoaded ? 1 : 0, now(), p.frameIndex ?? null, JSON.stringify({ gameBuild: p.gameBuild, modVersion: p.modVersion, saveIdentity: p.saveIdentity }));
      s = session(p.sessionId);
    });
     if (p.cityName) prepare('UPDATE cities SET current_name=? WHERE city_key=?').run(String(p.cityName).slice(0, 200), s.city_key);
     return { cityKey: s.city_key, timelineId: s.timeline_id, sessionId: p.sessionId, identityStatus: prepare('SELECT identity_source FROM cities WHERE city_key=?').get(s.city_key).identity_source, config: getSettings().collector };
  }
  function heartbeat(p) {
    const s = session(p.sessionId); if (!s) fail('请先握手', 409, 'unknown_session');
    // Heartbeats never rewrite a timeline: the collector starts a new world session on rollback.
    prepare('UPDATE sessions SET world_loaded=?,last_heartbeat=?,frame_index=?,game_time=?,paused=? WHERE session_key=?').run(p.worldLoaded ? 1 : 0, now(), p.frameIndex ?? null, p.gameTime ?? null, p.paused ? 1 : 0, p.sessionId);
    if(p.queueMetrics)recordRuntime(db,s.id,now(),p.queueMetrics);
    return { accepted: true, config: getSettings().collector };
  }
  function associate(p) {
    if (!['city', 'subject'].includes(p.kind) || !identifier(p.fromId) || !identifier(p.toId) || !p.evidence) fail('关联需两个 ID 和显式确认说明');
     const table = p.kind === 'city' ? 'cities' : 'subjects', key = p.kind === 'city' ? 'city_key' : 'subject_key';
    for (const value of [p.fromId, p.toId]) if (!prepare(`SELECT 1 FROM ${table} WHERE ${key}=?`).get(value)) fail('关联对象不存在', 404);
    if (p.fromId === p.toId) fail('不能关联到自身');
    const association = id();
    prepare('INSERT INTO identity_associations VALUES(?,?,?,?,?,?)').run(association, p.fromId, p.toId, p.kind, String(p.evidence).slice(0, 2000), now());
    // Keep evidence and history in their original timelines; explicit links are visible in profiles.
    return { id: association, kind: p.kind, fromId: p.fromId, toId: p.toId, status: 'linked' };
  }
  return { hello, heartbeat, session, associate };
}
