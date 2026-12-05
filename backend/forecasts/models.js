const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const mae = a => a.length ? mean(a.map(Math.abs)) : null;
function prediction(values, horizon, model) {
  if (model === 'flat') return values.at(-1);
  if (model === 'moving_average') return mean(values.slice(-3));
  const v = values.slice(-7), x = mean(v.map((_, i) => i)), y = mean(v);
  const slope = v.reduce((s, n, i) => s + (i - x) * (n - y), 0) / v.reduce((s, _, i) => s + (i - x) ** 2, 0);
  return values.at(-1) + slope * Array.from({ length: horizon }, (_, i) => .8 ** (i + 1)).reduce((a, b) => a + b, 0);
}
export function forecast(series, { target = 'population', horizon = 3, minValidDays = 7, minResidualSamples = 20 } = {}) {
  const valid = series.filter(p => typeof p.value === 'number' && Number.isFinite(p.value));
  const consecutive = [];
  for (const row of valid) {
    if (consecutive.length && Date.parse(row.day) - Date.parse(consecutive.at(-1).day) !== 86400000) consecutive.length = 0;
    consecutive.push(row);
  }
  const base = { target, horizon, validDays: valid.length, consecutiveDays: consecutive.length, requiredDays: minValidDays, historical: valid, modelVersion: 'damped-baseline-1', unit: series.at(-1)?.unit || 'raw' };
  if (consecutive.length < minValidDays) return { ...base, status: 'accumulating', reason: '连续有效游戏日不足，缺测日不回填', points: [] };
  const values = consecutive.map(p => p.value), models = ['flat', 'moving_average', 'damped_trend'], errors = {};
  for (const model of models) {
    errors[model] = [];
    for (let origin = minValidDays; origin + horizon <= values.length; origin++) errors[model].push(values[origin + horizon - 1] - prediction(values.slice(0, origin), horizon, model));
  }
  const scores = Object.fromEntries(models.map(m => [m, mae(errors[m])]));
  const model = models.reduce((best, m) => scores[m] != null && scores[m] < (scores[best] ?? Infinity) ? m : best, 'flat');
  const residuals = errors[model].map(Math.abs).sort((a, b) => a - b), spread = residuals.length >= minResidualSamples ? residuals[Math.min(residuals.length - 1, Math.ceil(residuals.length * .9) - 1)] : null;
  const nonnegative = !/money|profit|balance/.test(target);
  const clamp = value => nonnegative ? Math.max(0, value) : value;
  const estimate = clamp(prediction(values, horizon, model));
  return { ...base, status: 'available', model, scores, residualSamples: residuals.length, baselineComparison: scores.flat == null ? '尚无足够滚动回测，采用持平基线' : '按当前预测跨度滚动回测 MAE 选择；不使用未来样本', originDay: consecutive.at(-1).day, points: [{ targetDay: new Date(Date.parse(consecutive.at(-1).day) + horizon * 86400000).toISOString().slice(0, 10), estimate, lower: spread == null ? null : clamp(estimate - spread), upper: spread == null ? null : clamp(estimate + spread), intervalMethod: spread == null ? null : 'rolling_absolute_residual_90pct' }], limitations: ['保持现有政策和容量的统计基线', '未经观测的政策变化、灾害和建设计划未纳入'] };
}
