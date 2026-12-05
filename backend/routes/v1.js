import { EventEmitter } from 'node:events';
import { statfsSync } from 'node:fs';
import { loadConfig, validateSettings } from '../config.js';
import { createIdentity } from '../services/identity.js';
import { createAnalytics } from '../services/analytics.js';
import { subjectAt, contextFacts } from '../services/context.js';
import { captureStatus } from '../store/write.js';
import { sampleSummary,sampleScan,usesHouseholdSampling,subjectsAt,countsAt,captureAt,metricRows,metricApi,namesAt,history,subjectRecord } from '../store/read.js';
import { kinds as kindCodes } from '../store/codes.js';
import { runtimeRows,runtimeCoverage,runtimeRetentionCandidates } from '../store/runtime.js';
import { latestSession,cityIdentity,requestedEntities,cities,timelines,timelineBelongs,metricDefinitions } from '../store/metadata.js';
import { districtStatistics } from '../services/districts.js';
import { mapLayers } from '../services/map.js';
import { subscribeUpdates } from '../services/stream.js';
import { runtimeQuantiles } from '../services/runtime-metrics.js';
import { id, now, parse, fail, detail, page, statements } from '../services/common.js';
import { createWriter } from '../services/writer-client.js';
import { openDatabase } from '../db.js';

const collections = { citizens: 'citizen', companies: 'company', buildings: 'building', roads: 'road', districts: 'district', households: 'household', transport: 'transport' };
export function createV1(db, { writer: suppliedWriter, writerOptions, readOnlyConnection = false } = {}) {
  const dbFile = db.prepare('PRAGMA database_list').get()?.file;
  let ownsReadConnection = false;
  if (dbFile) {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA query_only=ON;');
    if (!readOnlyConnection) { db = openDatabase(dbFile, { readOnly: true }); ownsReadConnection = true; }
  }
  const prepare = statements(db);
  let settings = validateSettings(parse(db.prepare("SELECT value_json FROM app_settings WHERE key='config'").get()?.value_json, {}), loadConfig());
  const getSettings = () => settings;
  const events = new EventEmitter(); events.setMaxListeners(32);
  const streams = new Set();
  const notify = event => { if (event.type === 'settings') settings = event.settings; events.emit('update', event); };
  const writer = suppliedWriter || createWriter({ db, notify, ...writerOptions });
  const identity = createIdentity(db, getSettings);
  const ai = { enqueue: (type, contextId, version, input) => writer.call('ai.enqueue', { type, contextId, version, input }), retry: jobId => writer.call('ai.retry', { jobId }), configured: () => Boolean(settings.ai.enabled && (process.env.OPENAI_API_KEY && (settings.ai.model || process.env.OPENAI_MODEL))) };
  const readAnalytics = createAnalytics(db, getSettings, () => ({ status: 'skipped' }), notify);
  const analytics = { ranking: readAnalytics.ranking, landValues: readAnalytics.landValues, summarize: (timelineId, date) => writer.call('analytics.summarize', { timelineId, date }), runForecast: (timelineId, target, horizon, asOf) => writer.call('analytics.forecast', { timelineId, target, horizon, asOf }), stop: () => readAnalytics.stop() };
  const content = { processTimeline: timelineId => writer.call('content.processTimeline', { timelineId }), createPost: (...args) => writer.call('content.createPost', { args }), comments: post => writer.call('content.comments', { post }), apply: (...args) => writer.call('content.apply', { args }) };
  const ingestion = { ingest: payload => writer.call('ingest', payload), status: (captureId, sessionId) => captureStatus(db, captureId, sessionId) };
  const identityApi = { ...identity, hello: payload => writer.call('hello', payload), heartbeat: payload => writer.call('heartbeat', payload), associate: payload => writer.call('associate', payload) };
  let stopPromise;
  function status() {
    const s=latestSession(db);
    const capture = s?.last_capture_at ? {collected_at:s.last_capture_at}:null;
    const live = Boolean(s && Date.now() - Date.parse(s.last_heartbeat) < settings.status.heartbeatStaleSeconds * 1000);
    return { version:'0.4.0', backendOnline: true, writer: writer.status(), collectorOnline: live, gameLoaded: live && Boolean(s.world_loaded), paused: Boolean(s?.paused), lastHeartbeat: s?.last_heartbeat || null, lastBusinessData: capture?.collected_at || null, dataFreshness: !capture ? 'missing' : live ? (s.paused ? 'paused' : 'available') : 'stale', cityKey: s?.city_key, timelineId: s?.timeline_id, sessionId: s?.session_key, capabilities: parse(s?.capabilities_json, {}), aiConfigured: ai.configured(), queues: prepare('SELECT status,COUNT(*) count FROM ai_jobs GROUP BY status').all(), identityStatus: s ? cityIdentity(db,s.city_key) : null };
  }
  const contentRow = row => row && ({ ...row, ...parse(row.data_json, {}), aiStatus: row.status });
  async function route(req, res, url, body, json) {
    const path = url.pathname, method = req.method, q = url.searchParams;
    if (!path.startsWith('/api/v1/')) return false;
    const send = (value, code = 200) => { json(res, code, value); return true; };
    if (path === '/api/v1/status') return send(detail(status()));
    if (path === '/api/v1/archives') return send(page(db.prepare('SELECT * FROM database_archives ORDER BY created_at DESC').all().map(row=>({...row,summary:parse(row.summary_json),readOnly:true})),200,{reason:'历史数据库完整保留，不作为当前抽样数据；恢复查看时请使用副本。'}));
    if (path === '/api/v1/stream' && method === 'GET') {
      if (events.listenerCount('update') >= 24) fail('订阅数量已达上限', 429);
      const close = subscribeUpdates(req, res, events, status(), close => streams.delete(close));
      if (!res.destroyed && !res.writableEnded) streams.add(close); return true;
    }
    if (path === '/api/v1/collector/hello' && method === 'POST') return send(await writer.call('hello', await body(req)));
    if (path === '/api/v1/collector/heartbeat' && method === 'POST') return send(await writer.call('heartbeat', await body(req)));
    if (path === '/api/v1/collector/captures' && method === 'POST') return send(await ingestion.ingest(await body(req)), 202);
    const captureMatch = path.match(/^\/api\/v1\/collector\/captures\/([^/]+)$/);
    if (captureMatch) return send(ingestion.status(captureMatch[1], q.get('sessionId')));
    if (path === '/api/v1/collector/requests' && method === 'GET') {
      const sessionId = q.get('sessionId'); if (!identity.session(sessionId)) fail('未知会话', 409);
      await writer.call('expireRequests', { at: now() });
      return send(requestedEntities(db,sessionId));
    }
    const ack = path.match(/^\/api\/v1\/collector\/requests\/([^/]+)\/ack$/);
    if (ack && method === 'POST') {
      const p = await body(req); return send(await writer.call('ackRequest', { id: ack[1], ...p }));
    }
    if (path === '/api/v1/identity/associations' && method === 'POST') return send(detail(await writer.call('associate', await body(req))), 201);
    if (path === '/api/v1/settings') {
      if (method === 'PUT') { let patch; try { patch = await body(req); validateSettings(patch, settings); } catch (error) { fail(error.message); } settings = await writer.call('settings.update', { settings: patch }); }
      return send(detail({ ...settings, aiConnection: { configured: ai.configured(), model: settings.ai.model || process.env.OPENAI_MODEL || null, endpoint: settings.ai.endpoint || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1/chat/completions' } }));
    }
    if (path === '/api/v1/runtime/metrics') {
      const samples = runtimeRows(db);
      const quantile = field => runtimeQuantiles(samples, field);
      const file = db.prepare('PRAGMA database_list').get()?.file;
      const disk = statfsSync(file || process.cwd());
      return send(detail({status:status(),samples,frameMs:quantile('frameMs'),readMs:quantile('readMs'),jobWaitMs:quantile('jobWaitMs'),serializeMs:quantile('serializeMs'),networkMs:quantile('networkMs'),...runtimeCoverage(db),runtimeRetention:runtimeRetentionCandidates(db,{days:settings.storage.runtimeRetentionDays}),dbBytes:prepare('PRAGMA page_count').get().page_count*prepare('PRAGMA page_size').get().page_size,freeGiB:Number(disk.bavail)*Number(disk.bsize)/1024**3,processMemory:process.memoryUsage(),cpu:process.cpuUsage(),aiUsage:prepare('SELECT model,SUM(input_tokens) inputTokens,SUM(output_tokens) outputTokens,COUNT(*) runs FROM ai_runs GROUP BY model').all(),jobs:prepare('SELECT id,type,status,attempts,error,next_attempt_at FROM ai_jobs ORDER BY rowid DESC LIMIT 30').all()}));
    }
    const jobMatch = path.match(/^\/api\/v1\/jobs\/([^/]+)$/);
    if (jobMatch) return send(detail(db.prepare('SELECT id,type,status,attempts,error,result_json FROM ai_jobs WHERE id=?').get(jobMatch[1]) || db.prepare('SELECT * FROM read_requests WHERE id=?').get(jobMatch[1]) || db.prepare('SELECT id,data_json FROM forecast_runs WHERE id=?').get(jobMatch[1])));
    if (path === '/api/v1/cities') {
      const current=cities(db);
      const legacy = db.prepare('SELECT save_id,city_name name FROM city_saves ORDER BY last_seen_at DESC').all().map(row => ({ id: `legacy:${row.save_id}`, city_key: `legacy:${row.save_id}`, name: row.name, identityStatus: 'legacy', saveId: row.save_id }));
      return send(page([...current, ...legacy], 200));
    }
    const timelineList = path.match(/^\/api\/v1\/cities\/([^/]+)\/timelines$/);
    if (timelineList) {
      const cityKey = decodeURIComponent(timelineList[1]);
      if (cityKey.startsWith('legacy:')) return send(page([{ id: 'legacy', reason: 'legacy', city_key: cityKey }], 200, { availability: 'partial', reason: '旧协议无实体与可靠时间线' }));
      return send(page(timelines(db,cityKey),200));
    }
    const match = path.match(/^\/api\/v1\/cities\/([^/]+)\/timelines\/([^/]+)\/(.*)$/);
    if (!match) fail('接口不存在', 404);
    const cityKey = decodeURIComponent(match[1]), timelineId = decodeURIComponent(match[2]), segments = match[3].split('/').map(decodeURIComponent), resource = segments[0], target = segments[1], action = segments[2];
    const limit = Math.max(1, Math.min(200, Number(q.get('limit')) || 50)), cursor = q.get('cursor') || '', frame = q.has('asOfFrame') ? Number(q.get('asOfFrame')) : Number.MAX_SAFE_INTEGER;
    if (!Number.isSafeInteger(frame) || frame < 0) fail('无效历史帧');
    if (timelineId === 'legacy' && cityKey.startsWith('legacy:')) {
      const city = db.prepare('SELECT * FROM city_saves WHERE save_id=?').get(cityKey.slice(7)); if (!city) fail('旧城市不存在', 404);
      if (resource === 'reports') return send(page(db.prepare('SELECT * FROM daily_reports WHERE city_id=? ORDER BY game_date DESC').all(city.id).map(r => ({ id: r.id, game_date: r.game_date, body: r.ai_markdown, status: r.ai_status, ...parse(r.stats_json) })), 200, { availability: 'partial', reason: '历史旧协议日报，日期可能跨读档' }));
      if (resource === 'overview') return send(detail({ legacy: true, city, snapshot: db.prepare('SELECT * FROM snapshots WHERE city_id=? ORDER BY id DESC LIMIT 1').get(city.id), status: status() }, { availability: 'partial', reason: '旧协议记录，来源时间线未知' }));
      return send(page([], limit, { availability: 'unsupported', reason: '旧协议未采集此领域' }));
    }
    if(!timelineBelongs(db,timelineId,cityKey))fail('城市时间线不存在',404);
    if (resource === 'overview') {
      const rawCapture=captureAt(db,timelineId,frame),capture=rawCapture&&(({row_id,scan,domain,...row})=>row)(rawCapture);
      return send(detail({status:status(),capture,metrics:capture?metricRows(db,timelineId,frame,{captureKey:capture.capture_key}).map(({id,definition,capture,series,sample_key,game_date,game_time,...row})=>row):[],counts:countsAt(db,timelineId,frame),sampling:sampleSummary(db,timelineId,frame),posts:prepare('SELECT * FROM posts WHERE timeline_id=? AND frame<=? ORDER BY frame DESC LIMIT 3').all(timelineId,frame).map(contentRow),reports:prepare('SELECT * FROM reports WHERE timeline_id=? ORDER BY game_date DESC,aggregate_version DESC LIMIT 1').all(timelineId).map(contentRow)},{availability:capture?'available':'missing'}));
    }
    if (resource === 'metrics') {
      const keys = (q.get('keys') || '').split(',').filter(Boolean);
      const rows = metricRows(db,timelineId,frame,{keys,scopeId:q.get('scopeId'),from:q.get('from'),to:q.get('to'),cursor,limit:limit+1}).map(metricApi);
      return send(page(rows, limit));
    }
    if(resource==='metric-definitions')return send(page(metricDefinitions(db),1000));
    if (resource === 'businesses') {
      const companiesAll=subjectsAt(db,timelineId,frame,{kind:'company'}),properties=new Set(companiesAll.flatMap(row=>row.relations.filter(r=>r.relation_type==='rents').map(r=>r.to_id)));
      const buildings = subjectsAt(db,timelineId,frame,{kind:'building',keys:[...properties],cursor,limit:limit+1});
      const rows = buildings.map(row => {
        const profile = row, building = profile.snapshot;
        const companies = companiesAll.filter(company=>company.relations.some(r=>r.relation_type==='rents'&&r.to_id===row.id));
        const totals = {};
        for (const field of ['income','profit','worth','wagePaid','rentPaid','taxPaid','employeeCount','customers']) {
          const values = companies.map(c => c.snapshot.data?.[field]).filter(Number.isFinite);
          totals[field] = values.length ? values.reduce((sum, value) => sum + value, 0) : null;
        }
        return { ...profile, companies: companies.map(c => ({id:c.id,name:c.nameAtCapture,observedFrame:c.observedFrame,...c.snapshot.data})), companyCount: companies.length, totals, buildingName: profile.nameAtCapture, address: building.name?.address || null };
      });
      return send(page(rows, limit, { scope: '按租赁建筑分组', reason: '经营数值按楼内已观测经营主体汇总；统计周期待确认', availability: rows.length > 0 ? 'available' : 'missing' }));
    }
    if (collections[resource] || resource === 'subjects') {
      const kind = collections[resource];
      if (!target) {
        const residents=['citizen','household'].includes(kind);
        const panel=residents?sampleScan(db,timelineId,frame):null;
        const onlySample=residents&&q.get('scope')!=='all'&&(panel||usesHouseholdSampling(db,timelineId));
        if(onlySample&&!panel)return send(page([],limit,{scope:'sample_households',availability:'missing',reason:'等待第一个家庭随机样本批次；额外采集可在全部已观测中查看。'}));
        const rows = subjectsAt(db,timelineId,frame,{kind,cursor,limit:limit+1,...(onlySample?{sampleId:panel.id}:{})});
        return send(page(rows,limit,residents?{...sampleSummary(db,timelineId,frame),scope:onlySample?'sample_households':'observed_objects',reason:onlySample?'随机样本档案；额外采集可切换查看，不作为全城人口统计。':'全部已观测档案，含额外采集与旧记录；不代表全城覆盖。'}:{}));
      }
      const subject = subjectAt(db, target, frame, timelineId); if (!subject || (kind && subject.kind !== kind)) fail('该时点没有对象记录', 404);
      if (subject.kind === 'district') subject.snapshot.data = { ...subject.snapshot.data, ...districtStatistics(db, timelineId, frame).find(d => d.id === subject.id) };
      if (action === 'refresh' && method === 'POST') {
        const p = await body(req), scopes = p.scopes || ['profile', 'names', 'relations'];
        if (!Array.isArray(scopes) || !scopes.length || scopes.some(s => !['profile', 'names', 'relations', 'geometry'].includes(s))) fail('刷新范围不受支持');
        if (!settings.collector.enabled) return send(detail({ status: 'unavailable', reason: '游戏数据采集已关闭，重新开启后可刷新' }), 202);
        return send(detail(await writer.call('refresh', { cityKey, target, scopes })), 202);
      }
      if (action === 'names') return send(page(namesAt(db,target,frame),200));
      if (action === 'history') {
        const rows=history(db,target,timelineId,frame,limit,cursor);
        const items=rows.slice(0,limit),last=items.at(-1);
        return send({items,nextCursor:rows.length>limit?Buffer.from(JSON.stringify({frame:last.observed_frame,seq:last.sequence})).toString('base64url'):null,asOf:now(),quality:{order:'最近观测优先'}});
      }
      if (action === 'activity') return send(page(db.prepare('SELECT DISTINCT p.* FROM posts p LEFT JOIN content_mentions m ON m.content_id=p.id WHERE p.timeline_id=? AND p.frame<=? AND (p.author_id=? OR m.subject_id=?) ORDER BY p.frame DESC LIMIT ?').all(timelineId, frame, target, target, limit + 1).map(contentRow), limit));
      if (action === 'tenants') {
        const allTenants=subjectsAt(db,timelineId,frame,{relatedTo:target,relationType:3}),rows=allTenants.filter(row=>row.id>cursor).slice(0,limit+1),observed=allTenants.length;
        const total = subject.snapshot.data?.tenantCount;
        const memberMap=new Map(subjectsAt(db,timelineId,frame,{keys:[...new Set(rows.flatMap(row=>row.snapshot.data?.memberIds||[]))]}).map(row=>[row.id,row]));
        for (const row of rows) row.members = (row.snapshot.data?.memberIds || []).map(memberId => { const member=memberMap.get(memberId);return member&&{id:member.id,name:member.nameAtCapture,kind:member.kind}; }).filter(Boolean);
        const sampled=subject.snapshot.data?.tenantDetailsScope==='sample_households';
        return send(page(rows, limit, { scope:sampled?'sample_households':'observed_objects',availability: observed === total && subject.snapshot.data?.tenantListPartial === false ? 'available' : 'partial', observed, total: total ?? null, observedFrame:subject.snapshot.data?.tenantsObservedFrame ?? subject.observedFrame, reason:sampled?'这里只列样本家庭、额外采集和经营主体；建筑户数、租金为独立汇总，不要求详细列表覆盖全楼。':'家庭与经营主体分别列出；住户数据按周期采集' }));
      }
      if (subject.kind === 'company') { const buildingId = subject.snapshot.data?.propertyId; const building = buildingId && subjectAt(db,buildingId,frame,timelineId); if (building) subject.operatingBuilding = {id:building.id,name:building.nameAtCapture,address:building.snapshot.name?.address}; }
      if (subject.kind === 'household') subject.members = (subject.snapshot.data?.memberIds || []).map(memberId => { const member = subjectAt(db,memberId,frame,timelineId); return member && { id:member.id,name:member.nameAtCapture,kind:member.kind }; }).filter(Boolean);
      const associations = db.prepare("SELECT * FROM identity_associations WHERE kind='subject' AND (from_id=? OR to_id=?)").all(target, target);
      return send(detail({ ...subject, associations, watched: Boolean(db.prepare('SELECT enabled FROM watchlist WHERE city_key=? AND subject_id=?').get(cityKey, target)?.enabled) }, { availability: subject.snapshot.quality?.availability || 'available', historical: frame !== Number.MAX_SAFE_INTEGER, observedFrame: subject.observedFrame,...(subject.snapshot.sampling?{sampling:subject.snapshot.sampling,reason:subject.snapshot.sampling.selected?'此档案观测来自随机抽样家庭':'额外采集：微谈作者、手动查看或关注；不计入随机样本统计'}:{}) }));
    }
    if (resource === 'feed') {
      let after = null; if (cursor) { try { after = JSON.parse(Buffer.from(cursor, 'base64url').toString()); } catch { fail('无效分页游标'); } }
      const popular = q.get('sort') === 'popular', score = popular ? "COALESCE(json_extract(p.data_json,'$.likes'),0)" : 'p.frame';
      const rows = db.prepare(`SELECT p.*,${score} sort_score FROM posts p WHERE timeline_id=? AND frame<=? AND version=(SELECT MAX(b.version) FROM posts b WHERE b.source_id=p.source_id AND b.timeline_id=p.timeline_id AND b.frame<=?) ${after ? `AND (${score}<? OR (${score}=? AND p.id<?))` : ''} ${q.get('kind') ? 'AND source_kind=?' : ''} ${q.get('topic') ? "AND json_extract(data_json,'$.topic')=?" : ''} ${q.get('districtId') ? "AND json_extract(data_json,'$.districtId')=?" : ''} ORDER BY sort_score DESC,p.id DESC LIMIT ?`).all(timelineId, frame, frame, ...(after ? [after.score, after.score, after.id] : []), ...(q.get('kind') ? [q.get('kind')] : []), ...(q.get('topic') ? [q.get('topic')] : []), ...(q.get('districtId') ? [q.get('districtId')] : []), limit + 1).map(contentRow);
      const items = rows.slice(0, limit), last = items.at(-1);
      return send({ items, nextCursor: rows.length > limit ? Buffer.from(JSON.stringify({ score: last.sort_score, id: last.id })).toString('base64url') : null, asOf: now(), quality: { historical: frame !== Number.MAX_SAFE_INTEGER } });
    }
    if (resource === 'posts') {
      const post = db.prepare('SELECT * FROM posts WHERE id=? AND timeline_id=? AND frame<=?').get(target, timelineId, frame); if (!post) fail('帖子不存在', 404);
      if (action === 'comments') return send(page(db.prepare('SELECT * FROM comments WHERE post_id=? ORDER BY id').all(target).map(contentRow), 200));
      if (action === 'regenerate' && method === 'POST') { const next = await writer.call('content.regenerate', { postId: target, timelineId }); return send(detail(contentRow(next)), 202); }
      return send(detail({ ...contentRow(post), versions: db.prepare('SELECT id,version,status FROM posts WHERE timeline_id=? AND source_id=? ORDER BY version').all(timelineId, post.source_id) }));
    }
    if (resource === 'contexts') { const row = db.prepare('SELECT * FROM context_bundles WHERE id=? AND timeline_id=?').get(target, timelineId); return send(detail(row && { ...row, facts: contextFacts(db,target), quality: parse(row.quality_json) })); }
    if (resource === 'reports') {
      if (target) {
        const row = db.prepare("SELECT * FROM reports WHERE timeline_id=? AND game_date=? AND json_extract(data_json,'$.quality.frames[1]')<=? ORDER BY aggregate_version DESC LIMIT 1").get(timelineId, target, frame); if (!row) fail('该时点日报尚无数据', 404);
        if (action === 'retry' && method === 'POST') {
          let job=db.prepare("SELECT * FROM ai_jobs WHERE type='report' AND context_id=?").get(row.id);
          if(job) await writer.call('ai.retry', { jobId: job.id });
          else {
            const metrics=parse(row.data_json).metrics||{},facts=Object.entries(metrics).map(([key,value])=>({evidenceId:`daily:${row.game_date}:${row.aggregate_version}:${key}`,type:'computed',field:key,value,availability:value.availability,visibility:'public'}));
            job=await writer.call('ai.enqueue', { type:'report', contextId:row.id, version:row.aggregate_version, input:{timelineId,gameDate:row.game_date,kind:'report',facts} });
          }
          return send(detail({jobId:job.id,status:job.status}),202);
        }
        return send(detail(contentRow(row)));
      }
      return send(page(db.prepare("SELECT r.* FROM reports r WHERE timeline_id=? AND json_extract(r.data_json,'$.quality.frames[1]')<=? AND aggregate_version=(SELECT MAX(b.aggregate_version) FROM reports b WHERE b.timeline_id=r.timeline_id AND b.game_date=r.game_date AND json_extract(b.data_json,'$.quality.frames[1]')<=?) ORDER BY game_date DESC LIMIT ?").all(timelineId, frame, frame, limit + 1).map(contentRow), limit));
    }
    if (resource === 'news') {
      return send(page([],limit,{availability:'unsupported',reason:'城市新闻已停用，不再采集、存储或生成；历史记录保留在归档库。'}));
    }
    if (resource === 'forecasts') return send(detail(await analytics.runForecast(timelineId, q.get('target') || 'population', Number(q.get('horizon')) || 3, frame)), target === 'recalculate' ? 202 : 200);
    if (resource === 'rankings') return send(analytics.ranking(timelineId, target, frame));
    if (resource === 'land-values') return send(analytics.landValues(timelineId, q.get('districtId'), frame));
    if (resource === 'map' && target === 'layers') {
      return send(mapLayers(db,timelineId,frame,settings.ui.maxMapFeaturesPerResponse,{districtId:q.get('districtId'),focusId:q.get('focusId')}));
    }
    if (resource === 'search') {
      const text = (q.get('q') || '').slice(0, 100), kinds = (q.get('kinds') || '').split(',').filter(Boolean);
      const rows=subjectsAt(db,timelineId,frame,{cursor,where:"s.current_name LIKE ? ESCAPE '\\'",args:[`%${text.replace(/[\\%_]/g,'\\$&')}%`]}).filter(row=>!kinds.length||kinds.includes(row.kind)).slice(0,limit+1).map(({id,city_key,timeline_id,kind,current_name,status,first_seen,last_seen})=>({id,city_key,timeline_id,kind,current_name,status,first_seen,last_seen}));
      return send(page(rows, limit));
    }
    if (resource === 'watchlist') {
      if (target && method === 'PUT') { const p=await body(req);return send(detail(await writer.call('watchlist.set', { cityKey, target, enabled:p.enabled }))); }
      const ids=prepare('SELECT subject_id FROM watchlist WHERE city_key=? AND enabled=1').all(cityKey).map(row=>row.subject_id);
      return send(page(subjectsAt(db,timelineId,frame,{keys:ids}).map(({id,city_key,timeline_id,kind,current_name,status,first_seen,last_seen})=>({id,city_key,timeline_id,kind,current_name,status,first_seen,last_seen})),200));
    }
    fail('接口不存在', 404);
  }
  return { route, status, identity: identityApi, ingestion, content, analytics, ai, writer, settings: getSettings, stop() { if (stopPromise) return stopPromise; for (const close of streams) close(); events.removeAllListeners(); stopPromise = Promise.all([writer.stop(), analytics.stop()]).finally(() => { if (ownsReadConnection) db.close(); }); return stopPromise; } };
}
