import { calculateDailyStats, pureDataReport } from './daily.js';
import { generateAiReport } from './ai.js';

const col = (key) => ({ population: 'population', money: 'money', income: 'income', expense: 'expense', workerCount: 'worker_count', unemployed: 'unemployed', residentialDemand: 'residential_demand', commercialDemand: 'commercial_demand', industrialDemand: 'industrial_demand', officeDemand: 'office_demand' }[key]);
const now = () => new Date().toISOString();

// Plausible bounds for a single city. Values outside are stored as NULL so one
// corrupt sample cannot poison a daily report; the raw payload is still kept.
const METRIC_RANGES = {
  population: [0, 1e9], money: [-1e12, 1e12], income: [-1e12, 1e12], expense: [-1e12, 1e12],
  workerCount: [0, 1e9], unemployed: [0, 1e9],
  residentialDemand: [-1e7, 1e7], commercialDemand: [-1e7, 1e7],
  industrialDemand: [-1e7, 1e7], officeDemand: [-1e7, 1e7]
};
const GAME_DATE = /^\d{4}-\d{2}-\d{2}$/;

function sanitizeMetrics(raw = {}) {
  const metrics = {}; let invalid = 0;
  for (const [key, [min, max]] of Object.entries(METRIC_RANGES)) {
    const value = raw?.[key];
    if (value === null || value === undefined) { metrics[key] = null; continue; }
    const number = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(number) || number < min || number > max) { metrics[key] = null; invalid++; }
    else metrics[key] = number;
  }
  return { metrics, invalid };
}

// Economy values are optional so older mod builds keep working unchanged.
const ECONOMY_RANGES = {
  companyCount: [0, 1e6], companyProfit: [-1e12, 1e12], companyIncome: [-1e12, 1e12],
  companyRentPaid: [-1e12, 1e12], companyWagePaid: [-1e12, 1e12], companyTaxPaid: [-1e12, 1e12],
  companyWorth: [-1e12, 1e12], companyCostBuyResource: [-1e12, 1e12],
  budgetIncome: [-1e12, 1e12], budgetExpense: [-1e12, 1e12], budgetTaxIncome: [-1e12, 1e12],
  budgetBalance: [-1e12, 1e12], householdWealth: [-1e12, 1e12], officeWealth: [-1e12, 1e12],
  serviceWealth: [-1e12, 1e12], processingWealth: [-1e12, 1e12], trade: [-1e12, 1e12],
  residentialTaxableIncome: [-1e12, 1e12], commercialTaxableIncome: [-1e12, 1e12],
  industrialTaxableIncome: [-1e12, 1e12], officeTaxableIncome: [-1e12, 1e12],
  touristIncome: [-1e12, 1e12], lodgingUsed: [0, 1e7], lodgingTotal: [0, 1e7]
};

function sanitizeEconomy(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const economy = {};
  for (const [key, [min, max]] of Object.entries(ECONOMY_RANGES)) {
    const value = raw[key];
    if (value === null || value === undefined) continue;
    const number = typeof value === 'number' ? value : Number(value);
    economy[key] = Number.isFinite(number) && number >= min && number <= max ? number : null;
  }
  return Object.keys(economy).length ? economy : null;
}

function sanitizeDistricts(raw) {
  if (!Array.isArray(raw)) return [];
  const districts = [];
  for (const item of raw.slice(0, 500)) {
    if (!item || typeof item !== 'object') continue;
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, 120) : '';
    if (!name) continue;
    const rent = Number(item.rent);
    if (!Number.isFinite(rent) || rent < 0 || rent > 1e12) continue;
    const properties = Number(item.properties);
    districts.push({ name, rent, properties: Number.isFinite(properties) && properties >= 0 && properties <= 1e6 ? Math.trunc(properties) : null });
  }
  return districts;
}

export function createService(db, options = {}) {
  const controller = new AbortController(), pending = new Set();
  let stopped = false;
  const getCity = db.prepare('SELECT * FROM city_saves WHERE save_id = ?');
  const getSamples = db.prepare('SELECT * FROM snapshots WHERE city_id = ? AND game_date = ? ORDER BY collected_at_utc, id');
  const getDailyStats = db.prepare('SELECT * FROM daily_stats WHERE city_id = ? AND game_date = ?');
  const getReport = db.prepare('SELECT * FROM daily_reports WHERE city_id = ? AND game_date = ?');
  const lastSnapshot = db.prepare('SELECT game_date, frame_index FROM snapshots WHERE city_id = ? ORDER BY id DESC LIMIT 1');
  const maxGameDate = db.prepare('SELECT MAX(game_date) AS d FROM snapshots WHERE city_id = ?');

  function ensureCity(saveId, name, at) {
    db.prepare(`INSERT INTO city_saves(save_id, city_name, first_seen_at, last_seen_at) VALUES(?,?,?,?) ON CONFLICT(save_id) DO UPDATE SET city_name=excluded.city_name,last_seen_at=excluded.last_seen_at`).run(saveId, name, at, at);
    return getCity.get(saveId);
  }

  // Persist (or refresh) the daily aggregates for one game date. Refreshing is what
  // makes a timeline reset visible instead of silently mixing two play sessions.
  function persistDay(city, date, { timelineReset = false } = {}) {
    if (!date) return null;
    const samples = getSamples.all(city.id, date);
    if (!samples.length) return null;
    const existingReport = getReport.get(city.id, date);
    const existingStats = getDailyStats.get(city.id, date);
    const alreadyReset = existingStats?.data_quality === 'timeline_reset';
    const stats = calculateDailyStats(samples, { timelineReset: timelineReset || alreadyReset });
    stats.gameDate = date; stats.cityId = city.id;
    const t = now();
    if (!existingReport) {
      db.prepare(`INSERT INTO daily_stats(city_id,game_date,sample_count,data_quality,first_population,last_population,average_population,population_change,population_change_rate,first_money,last_money,average_money,money_change,money_change_rate,average_income,average_expense,first_unemployed,last_unemployed,average_unemployed,unemployment_rate,paused_sample_count,created_at_utc) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(city.id,date,stats.sampleCount,stats.dataQuality,stats.firstPopulation,stats.lastPopulation,stats.averagePopulation,stats.populationChange,stats.populationChangeRate,stats.firstMoney,stats.lastMoney,stats.averageMoney,stats.moneyChange,stats.moneyChangeRate,stats.averageIncome,stats.averageExpense,stats.firstUnemployed,stats.lastUnemployed,stats.averageUnemployed,stats.unemploymentRate,stats.pausedSampleCount,t);
      const fallback = pureDataReport(stats); const ai = options.ai === false ? { status: 'skipped', markdown: null, model: null, error: null } : { status: 'pending', markdown: null, model: null, error: null };
      db.prepare(`INSERT INTO daily_reports(city_id,game_date,stats_json,ai_markdown,ai_status,ai_model,error,created_at_utc,updated_at_utc) VALUES(?,?,?,?,?,?,?,?,?)`).run(city.id,date,JSON.stringify(stats),ai.markdown || fallback,ai.status,ai.model,ai.error,t,t);
      if (ai.status === 'pending') void updateAi(city.id, date, stats);
      return getReport.get(city.id, date);
    }
    db.prepare(`UPDATE daily_stats SET sample_count=?,data_quality=?,first_population=?,last_population=?,average_population=?,population_change=?,population_change_rate=?,first_money=?,last_money=?,average_money=?,money_change=?,money_change_rate=?,average_income=?,average_expense=?,first_unemployed=?,last_unemployed=?,average_unemployed=?,unemployment_rate=?,paused_sample_count=? WHERE city_id=? AND game_date=?`).run(stats.sampleCount,stats.dataQuality,stats.firstPopulation,stats.lastPopulation,stats.averagePopulation,stats.populationChange,stats.populationChangeRate,stats.firstMoney,stats.lastMoney,stats.averageMoney,stats.moneyChange,stats.moneyChangeRate,stats.averageIncome,stats.averageExpense,stats.firstUnemployed,stats.lastUnemployed,stats.averageUnemployed,stats.unemploymentRate,stats.pausedSampleCount,city.id,date);
    // A finished AI narrative is kept; otherwise regenerate the pure-data text.
    const unchanged = existingReport.stats_json === JSON.stringify(stats);
    const markdown = unchanged && existingReport.ai_status === 'success' ? existingReport.ai_markdown : pureDataReport(stats);
    db.prepare('UPDATE daily_reports SET stats_json=?,ai_markdown=?,ai_status=?,updated_at_utc=? WHERE id=?').run(JSON.stringify(stats), markdown, unchanged ? existingReport.ai_status : 'skipped', t, existingReport.id);
    return getReport.get(city.id, date);
  }

  function finalize(city, date) { return persistDay(city, date); }

  function updateAi(cityId, date, stats) {
    const task = generateAiReport(stats, { ...options.aiOptions, signal: controller.signal }).then(ai => {
      if (stopped) return;
      db.prepare('UPDATE daily_reports SET ai_markdown=?,ai_status=?,ai_model=?,error=?,updated_at_utc=? WHERE city_id=? AND game_date=?').run(ai.markdown || pureDataReport(stats), ai.status, ai.model, ai.error, now(), cityId, date);
    }).finally(() => pending.delete(task));
    pending.add(task);
    return task;
  }

  function ingest(payload) {
    if (!payload?.city?.saveId || !payload.gameDate || !payload.collectedAtUtc) throw new Error('city.saveId, gameDate and collectedAtUtc are required');
    if (!GAME_DATE.test(payload.gameDate)) throw new Error('invalid gameDate format');
    const legacyDate = typeof payload.collectedAtUtc === 'string' && payload.collectedAtUtc.match(/^\/Date\((\d+)(?:[+-]\d+)?\)\/$/);
    if (legacyDate) payload = { ...payload, collectedAtUtc: new Date(Number(legacyDate[1])).toISOString(), sourceDateFormat: 'dotnet_legacy' };
    if (Number.isNaN(Date.parse(payload.collectedAtUtc))) throw new Error('invalid collectedAtUtc');
    const { metrics, invalid } = sanitizeMetrics(payload.metrics || {});
    const economy = sanitizeEconomy(payload.economy);
    if (economy) { if (economy.budgetIncome != null) metrics.income = economy.budgetIncome; if (economy.budgetExpense != null) metrics.expense = economy.budgetExpense; }
    const districts = sanitizeDistricts(payload.districts);
    if (invalid > 0) payload.validation = { invalidMetrics: invalid };
    const at = payload.collectedAtUtc, city = ensureCity(payload.city.saveId, payload.city.name || payload.city.saveId, at);

    const previous = lastSnapshot.get(city.id);
    const maxDate = maxGameDate.get(city.id)?.d ?? null;
    const frame = Number.isFinite(Number(payload.frameIndex)) ? Number(payload.frameIndex) : null;
    const timelineReset = Boolean(previous) && (
      (maxDate && payload.gameDate < maxDate) ||
      (previous.game_date === payload.gameDate && frame !== null && previous.frame_index !== null && frame < previous.frame_index)
    );

    const args = [city.id,at,payload.gameDate,payload.gameTime ?? null,payload.frameIndex ?? null,payload.selectedSpeed ?? null,payload.paused ? 1 : 0,...['population','money','income','expense','workerCount','unemployed','residentialDemand','commercialDemand','industrialDemand','officeDemand'].map(k => metrics[k]),JSON.stringify(payload),
      economy ? JSON.stringify(economy) : null, districts.length ? JSON.stringify(districts) : null,
      economy?.companyProfit ?? null, economy?.companyRentPaid ?? null, economy?.budgetExpense ?? null];
    const result = db.prepare(`INSERT OR IGNORE INTO snapshots(city_id,collected_at_utc,game_date,game_time,frame_index,selected_speed,paused,population,money,income,expense,worker_count,unemployed,residential_demand,commercial_demand,industrial_demand,office_demand,raw_json,economy_json,districts_json,company_profit,company_rent_paid,budget_expense) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(...args);
    if (result.changes > 0 && districts.length) {
      const insertDistrict = db.prepare('INSERT OR IGNORE INTO district_rents(city_id,collected_at_utc,game_date,district_name,rent,properties) VALUES(?,?,?,?,?,?)');
      for (const district of districts) insertDistrict.run(city.id, at, payload.gameDate, district.name, district.rent, district.properties);
    }

    let finalized = null;
    if (maxDate && payload.gameDate > maxDate) finalized = persistDay(city, maxDate);
    else if (timelineReset && maxDate && maxDate !== payload.gameDate) finalized = persistDay(city, maxDate);
    if (timelineReset) persistDay(city, payload.gameDate, { timelineReset: true });
    return { inserted: result.changes > 0, timelineReset, city, finalized, snapshotId: result.lastInsertRowid };
  }

  async function retry(saveId, date) { const city = getCity.get(saveId); const report = city && getReport.get(city.id, date); if (!report) return null; const stats = JSON.parse(report.stats_json); await updateAi(city.id,date,stats); if (stopped) throw Object.assign(new Error('Server stopping'), { status: 503 }); return db.prepare('SELECT * FROM daily_reports WHERE id=?').get(report.id); }
  return { ingest, finalize, retry, getCity, getSamples, db, stop() { stopped = true; controller.abort(); return Promise.allSettled([...pending]); } };
}
