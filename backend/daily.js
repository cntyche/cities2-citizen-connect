import { METRICS } from './db.js';

const n = (v) => v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null);
const avg = (values) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
const rate = (change, start) => start === null || start === 0 || change === null ? null : change / Math.abs(start);

export function calculateDailyStats(samples, options = {}) {
  if (!samples.length) throw new Error('Cannot calculate stats without samples');
  const values = (key) => samples.map(s => n(s[key])).filter(v => v !== null);
  const population = values('population'), money = values('money'), unemployed = values('unemployed');
  const first = (key) => { const v = values(key); return v[0] ?? null; };
  const last = (key) => { const v = values(key); return v.at(-1) ?? null; };
  const change = (key) => { const a = first(key), b = last(key); return a === null || b === null ? null : b - a; };
  const populationChange = change('population'), moneyChange = change('money');
  const paused = samples.filter(s => Boolean(s.paused)).length;
  const missingCore = ['population', 'money'].some(k => values(k).length === 0);
  return {
    sampleCount: samples.length,
    dataQuality: missingCore || samples.length < 2 ? 'insufficient'
      : options.timelineReset ? 'timeline_reset'
      : paused ? 'paused_samples'
      : 'complete',
    firstPopulation: first('population'), lastPopulation: last('population'), averagePopulation: avg(population), populationChange,
    populationChangeRate: rate(populationChange, first('population')), firstMoney: first('money'), lastMoney: last('money'), averageMoney: avg(money),
    moneyChange, moneyChangeRate: rate(moneyChange, first('money')), averageIncome: avg(values('income')), averageExpense: avg(values('expense')),
    firstUnemployed: first('unemployed'), lastUnemployed: last('unemployed'), averageUnemployed: avg(unemployed),
    unemploymentRate: values('unemployment_rate').length ? avg(values('unemployment_rate')) : null, pausedSampleCount: paused
  };
}

export function pureDataReport(stats) {
  const f = (v) => v === null || v === undefined ? '暂无数据' : Number(v).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  const resetNote = stats.dataQuality === 'timeline_reset'
    ? '> 注意：当天检测到读档/时间线回退，样本跨越两个时间线，变化值仅供参考。\n\n'
    : '';
  return `## ${stats.gameDate || ''} 纯数据日报\n\n${resetNote}- 样本数：${f(stats.sampleCount)}（数据质量：${stats.dataQuality}）\n- 人口：${f(stats.firstPopulation)} → ${f(stats.lastPopulation)}，变化 ${f(stats.populationChange)}\n- 资金：${f(stats.firstMoney)} → ${f(stats.lastMoney)}，变化 ${f(stats.moneyChange)}\n- 平均收入：${f(stats.averageIncome)}；平均支出：${f(stats.averageExpense)}\n- 平均失业人数：${f(stats.averageUnemployed)}；失业率：${stats.unemploymentRate == null ? '暂无数据' : f(stats.unemploymentRate * 100) + '%'}\n\n> AI 分析不可用，以上内容仅基于已接收快照计算。`;
}

export function metricColumns() { return METRICS.map(k => `${k[0].toLowerCase() === k[0] ? k : k}`); }
