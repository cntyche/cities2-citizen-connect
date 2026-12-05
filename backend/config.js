import fs from 'node:fs';

export const defaults = {
  server: { host: '127.0.0.1', maxBodyBytes: 1048576 },
  collector: { enabled: true, cityIntervalGameHours: 1, companyIntervalGameHours: 12, directoryIntervalGameDays: 1, tenantIntervalGameHours: 12, mapIntervalGameHours: 24, heartbeatRealSeconds: 5, requestPollRealSeconds: 3, maxReadMsPerUpdate: 2, maxEntitiesPerSlice: 64, maxOutboundQueueMiB: 32, targetPartKiB: 128, maxPendingReadRequests: 64, buildingSamplePercent: 2, singleHomeSamplePercent: 10, homelessSamplePercent: 2 },
  ai: { enabled: true, model: '', endpoint: '', concurrency: 1, timeoutMs: 45000, maxAttempts: 3, maxInputTokensPerJob: 6000, maxOutputTokensPerJob: 2000, maxTokensPerGameDay: 500000, maxTokensPerRealHour: 100000 },
  content: { maxEnhancedPostsPerGameDay: 30, commentCountMin: 3, commentCountMax: 5, commentCooldownGameHours: 6, relatedCitizenPoolSize: 500, minRelatedCitizenPoolSize: 20 },
  forecast: { horizonsGameDays: [1, 3, 7], minValidDays: 7, minResidualSamples: 20 },
  status: { heartbeatStaleSeconds: 20 },
  ui: { defaultPageSize: 50, maxMapFeaturesPerResponse: 5000 },
  // Diagnostic runtime history is retained by default.
  storage: { rawCaptureRetentionHours: 24, runtimeRetentionDays: 0 }
};

export function validateSettings(input = {}, base = defaults) {
  const result=Object.fromEntries(Object.entries(defaults).map(([section,values])=>[section,Object.fromEntries(Object.entries(values).map(([key,value])=>[key,structuredClone(base[section]?.[key]??value)]))]));
  for (const [section, values] of Object.entries(input)) {
    if (!result[section] || typeof values !== 'object' || !values) throw new Error(`未知设置 ${section}`);
    for (const [key, value] of Object.entries(values)) {
      const original = defaults[section]?.[key];
      if (original === undefined) {
        // These keys were never consumed.  Silently normalize old config
        // files instead of keeping misleading controls in the API.
        if (section === 'collector' && ['districtIntervalGameHours','nameRefreshRealSeconds','slowReadThresholdMs','maxActiveNames'].includes(key)) continue;
        throw new Error(`未知设置 ${section}.${key}`);
      }
      const allowZero = section === 'storage' && key === 'runtimeRetentionDays';
      if (typeof value !== typeof original || (typeof value === 'number' && (!Number.isFinite(value) || value < 0 || (!allowZero && value <= 0) || value > 1e7))) throw new Error(`无效设置 ${section}.${key}`);
      if (Array.isArray(original) && (!Array.isArray(value) || value.some(v => !Number.isInteger(v) || v < 1 || v > 30))) throw new Error(`无效预测跨度`);
      result[section][key] = value;
    }
  }
  if(!Number.isInteger(result.collector.maxEntitiesPerSlice)||result.collector.maxEntitiesPerSlice<1)throw new Error('每次切片实体数必须是1–64的整数');
  result.collector.maxEntitiesPerSlice = Math.min(64, result.collector.maxEntitiesPerSlice);
  if(!Number.isInteger(result.storage.runtimeRetentionDays))throw new Error('无效设置 storage.runtimeRetentionDays：保留天数必须是非负整数');
  result.collector.targetPartKiB = Math.max(1, Math.min(512, result.collector.targetPartKiB));
  result.collector.maxOutboundQueueMiB = Math.max(1, Math.min(32, result.collector.maxOutboundQueueMiB));
  result.collector.maxReadMsPerUpdate = Math.min(5, result.collector.maxReadMsPerUpdate);
  result.content.commentCountMin = Math.min(5, result.content.commentCountMin);
  result.content.commentCountMax = Math.max(result.content.commentCountMin, Math.min(5, result.content.commentCountMax));
  result.content.relatedCitizenPoolSize = Math.min(500, Math.max(1, Math.trunc(result.content.relatedCitizenPoolSize)));
  result.ai.concurrency = Math.min(4, result.ai.concurrency);
  for (const key of ['buildingSamplePercent','singleHomeSamplePercent','homelessSamplePercent']) if (!Number.isInteger(result.collector[key]) || result.collector[key] > 100) throw new Error(`无效抽样百分比 ${key}`);
  return result;
}

export function loadConfig() {
  const file = process.env.CITIZEN_CONNECT_CONFIG || 'config/citizen-connect.json';
  return fs.existsSync(file) ? validateSettings(JSON.parse(fs.readFileSync(file, 'utf8'))) : structuredClone(defaults);
}
