import { fail, finite } from './common.js';

export const kinds = new Set(['city', 'population', 'entity_directory', 'company', 'district', 'building', 'road', 'grid', 'citizen_context', 'names', 'events', 'read_response']);
export const subjectKinds = new Set(['citizen', 'household', 'company', 'building', 'road', 'district', 'transport']);
export const relationTypes = new Set(['household_member', 'lives_at', 'rents', 'works_for', 'works_at', 'studies_at', 'located_in', 'address_on', 'mentioned_in']);
export const availability = new Set(['available', 'missing', 'unsupported', 'invalid', 'stale', 'partial']);
export const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,180}$/.test(value);
export function validateEnvelope(p) {
  if (!p || ![3, 4].includes(p.schemaVersion) || !kinds.has(p.kind)) fail('需要版本 3/4 采集信封及有效 kind');
  for (const key of ['messageId', 'captureId', 'cityKey', 'timelineId', 'sessionId']) if (!identifier(p[key])) fail(`无效 ${key}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.gameDate) || Number.isNaN(Date.parse(p.gameDate + 'T00:00:00Z'))) fail('无效游戏日期');
  if (!/^\d{2}:\d{2}:\d{2}$/.test(p.gameTime) || !/^\d{4}-\d{2}-\d{2}T.*Z$/.test(p.collectedAtUtc) || Number.isNaN(Date.parse(p.collectedAtUtc))) fail('需要 ISO UTC 采集时间和游戏时间');
  for (const key of ['frameStart', 'frameEnd', 'partIndex', 'partCount']) if (!Number.isSafeInteger(p[key]) || p[key] < 0) fail(`无效 ${key}`);
  if (p.frameEnd < p.frameStart || p.partCount < 1 || p.partCount > 100000 || p.partIndex >= p.partCount) fail('无效分块或帧区间');
  for (const key of ['objects', 'relations', 'metrics']) if (!Array.isArray(p[key]) || p[key].length > 5000) fail(`无效 ${key} 数组`);
  if(p.tenancy!=null&&(!Array.isArray(p.tenancy)||p.tenancy.length>5000||p.schemaVersion!==4))fail('tenancy 需要 v4 数组且不超过5000行');
  if (!p.objects.length && !p.metrics.length && !p.events?.length && !p.layers?.length && !p.tenancy?.length && !p.quality?.emptyDomain) fail('空载荷不能表示完成采集');
  if (['city', 'population'].includes(p.kind) && !p.metrics.length) fail('城市批次需要指标');
  const ids = new Set();
  const exactNumber = value => (typeof value === 'number' && Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value))) || (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value));
  const validName = name => name && typeof name === 'object' && !Array.isArray(name) && typeof name.displayName === 'string' && name.displayName.length <= 1000;
  const flat = (value, multiple = 2) => Array.isArray(value) && value.length % multiple === 0 && value.every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n * 10 - Math.round(n * 10)) < 1e-6);
  for (const object of p.objects) {
    if (!identifier(object.subjectId) || !subjectKinds.has(object.kind) || ids.has(object.subjectId)) fail('无效或重复对象');
    ids.add(object.subjectId);
    const ref = object.entityRef;
    if (!ref || ref.sessionId !== p.sessionId || !Number.isSafeInteger(ref.index) || !Number.isSafeInteger(ref.version) || ref.index < 0 || ref.version < 0) fail('实体引用不属于会话');
    if (object.subjectId !== `${ref.sessionId}:${ref.index}:${ref.version}`) fail('主体键必须等于 entityRef.sessionId:index:version');
    if(object.data?.rent!=null&&!(typeof object.data.rent==='string'&&/^-?\d+(?:\.\d+)?$/.test(object.data.rent))&&!(typeof object.data.rent==='number'&&Number.isFinite(object.data.rent)&&(!Number.isInteger(object.data.rent)||Number.isSafeInteger(object.data.rent))))fail('精确大整数租金须用十进制字符串');
    if (!object.name || typeof object.name.displayName !== 'string' || object.name.displayName.length > 1000) fail('对象需要结构化名称');
    if (!Number.isSafeInteger(object.observedFrame) || object.observedFrame < p.frameStart || object.observedFrame > p.frameEnd) fail('对象观测帧不在采集区间');
    if(object.sampling?.selected && (!identifier(object.sampling.scanId) || !Number.isFinite(object.sampling.probability) || object.sampling.probability<=0 || object.sampling.probability>1)) fail('随机样本需要批次及有效入样概率');
    if (p.schemaVersion === 4) {
      if (!object.data || typeof object.data !== 'object' || Array.isArray(object.data)) fail('v4 对象需要 data');
      if (object.data.footprint != null && !flat(object.data.footprint)) fail('v4 footprint 需要一位小数的平铺 xz');
      if (object.data.geometry != null && !(object.kind === 'road' ? Array.isArray(object.data.geometry) && object.data.geometry.every(segment => flat(segment) && segment.length === 8) : flat(object.data.geometry))) fail('v4 geometry 需要一位小数的平铺 xz');
    }
  }
  const tenancyIds = new Set();
  for (const tenancy of p.tenancy || []) {
    if (!tenancy || typeof tenancy !== 'object' || !identifier(tenancy.subjectId) || tenancyIds.has(tenancy.subjectId)) fail('租赁行主体键无效或重复');
    tenancyIds.add(tenancy.subjectId);
    if (!tenancy.entityRef || tenancy.entityRef.sessionId !== p.sessionId || !Number.isSafeInteger(tenancy.entityRef.index) || !Number.isSafeInteger(tenancy.entityRef.version)||tenancy.entityRef.index<0||tenancy.entityRef.version<0) fail('租赁行实体引用不属于会话');
    if (tenancy.subjectId !== `${tenancy.entityRef.sessionId}:${tenancy.entityRef.index}:${tenancy.entityRef.version}`) fail('租赁行主体键无效');
    if (!Number.isSafeInteger(tenancy.observedFrame) || tenancy.observedFrame < p.frameStart || tenancy.observedFrame > p.frameEnd) fail('租赁行观测帧不在采集区间');
    if(tenancy.scanStartFrame!=null&&(!Number.isSafeInteger(tenancy.scanStartFrame)||tenancy.scanStartFrame<p.frameStart||tenancy.scanStartFrame>tenancy.observedFrame))fail('租赁扫描起始帧无效');
    if (tenancy.name != null && !validName(tenancy.name)) fail('租赁行需要结构化名称');
    if(tenancy.complete!=null&&typeof tenancy.complete!=='boolean')fail('租赁行 complete 必须为布尔值');
    for (const key of ['tenantCount','renterCount','households']) if (tenancy[key] != null && (!Number.isSafeInteger(tenancy[key]) || tenancy[key] < 0)) fail('租赁行计数无效');
    if (tenancy.rent != null && !exactNumber(tenancy.rent)) fail('租赁行租金无效，大整数须用十进制字符串');
    if (tenancy.households != null && tenancy.renterCount != null && tenancy.households > tenancy.renterCount) fail('家庭数不能大于有效租户数');
  }
  for (const relation of p.relations) if (!identifier(relation.fromSubjectId) || !identifier(relation.toSubjectId) || !relationTypes.has(relation.relationType)) fail('无效对象关系');
  if (p.schemaVersion === 4) {
    const ref = new RegExp(`^${p.sessionId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\d+:\\d+$`);
    for (const relation of p.relations) if (!ref.test(relation.fromSubjectId) || !ref.test(relation.toSubjectId) || (relation.observedFrame != null && (!Number.isSafeInteger(relation.observedFrame) || relation.observedFrame < p.frameStart || relation.observedFrame > p.frameEnd))) fail('v4 关系引用或观测帧无效');
    const q = p.quality;
    if (q?.scanId) {
      if (!identifier(q.scanId) || !Number.isSafeInteger(q.total) || !Number.isSafeInteger(q.processed) || q.processed < 0 || q.total < q.processed || typeof q.scanComplete !== 'boolean') fail('v4 扫描进度无效');
      if (q.skipped != null && (!Number.isSafeInteger(q.skipped) || q.skipped < 0 || q.skipped > q.processed)) fail('v4 skipped 无效');
      if (q.scanComplete && q.processed !== q.total) fail('v4 未处理完不能闭合扫描');
    }
  }
  const metricKeys=new Set(),evidenceIds=new Set();
  for (const metric of p.metrics) {
    if (!identifier(metric.metricKey) || !identifier(metric.evidenceId) || !availability.has(metric.availability)) fail('无效指标或证据');
    const key=JSON.stringify([metric.metricKey,String(metric.parameter??'')]);
    if(metricKeys.has(key)||evidenceIds.has(metric.evidenceId))fail('指标或证据不能重复');
    metricKeys.add(key);evidenceIds.add(metric.evidenceId);
    if (metric.scopeId != null && metric.scopeId !== p.cityKey) fail('指标范围必须是当前城市');
    if (!['point', 'daily', 'cumulative', 'rate', 'unknown'].includes(metric.semantic) || typeof metric.unit !== 'string' || typeof metric.period !== 'string') fail('指标需要单位、窗口及口径');
    if (metric.value != null && (!finite(metric.value) || (Number.isInteger(metric.value) && !Number.isSafeInteger(metric.value)))) fail('精确大整数须使用 rawValue 十进制字符串');
    if (typeof metric.rawValue === 'number' && !Number.isSafeInteger(metric.rawValue) && Number.isInteger(metric.rawValue)) fail('rawValue 精度丢失');
    if (metric.availability === 'available' && metric.value == null && metric.rawValue == null) fail('available 指标缺少值');
    if (!metric.observedAt || !Number.isSafeInteger(metric.observedAt.frame)) fail('指标缺少观测帧');
  }
  for (const event of p.events || []) if (!identifier(event.sourceEventId) || !['game_chirp', 'game_event', 'metric_change', 'ambient'].includes(event.sourceKind) || !Number.isSafeInteger(event.detectedFrame)) fail('无效事件');
  return p;
}
