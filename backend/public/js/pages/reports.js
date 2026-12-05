import { api } from '../api.js';
import { endpoint } from '../store.js';
import { esc, fmt, head, empty, metric, table, tag, quality, chart, labelFor, unitLabel, periodLabel, simulationDate, toast } from '../components/ui.js';

function bars(entries) {
  const groups=Map.groupBy(entries,([,m])=>`${m.unit}:${m.period}`);
  return [...groups.values()].map(items=>{const max=Math.max(1,...items.map(([,m])=>Math.abs(m.value||0)));return `<div class="report-bars">${items.map(([key,m])=>`<div class="report-bar"><div><span>${esc(labelFor(key))}</span><strong>${fmt(m.value)}</strong></div><div class="bar-track"><span style="width:${Math.abs(m.value||0)/max*100}%;background:${m.value<0?'var(--red)':'var(--teal)'}"></span></div><small>${esc(unitLabel(m.unit))} · ${esc(periodLabel(m.period))} · 变化 ${m.change>0?'+':''}${fmt(m.change)}</small></div>`).join('')}</div>`;}).join('');
}

export async function visualReports(date) {
  const response=await api(endpoint(date?`reports/${encodeURIComponent(date)}`:'reports'));
  const items=date?[response.data]:response.items;
  const groups=[['财政与经营',k=>/^(budget|income$|expense$|money$|loan|company)/.test(k)],['人口与生活',k=>/^population/.test(k)],['住房与需求',k=>/^housing|Demand$|^tax\./.test(k)],['公共服务与环境',k=>/^(electricity|water|traffic|weather)/.test(k)],['分类统计',k=>/^statistic\./.test(k)]];
  document.querySelector('#page').innerHTML=head('城市的一天','按主题阅读变化，查看真实观测趋势与采样覆盖。')+(items.length?items.map((r,index)=>{
    const metrics=r.metrics||{}, primary=['population','money','income','expense'],budget=Object.entries(metrics).filter(([k])=>['income','expense','budgetBalance'].includes(k));
    return `<article class="panel daily-report"><div class="section-title"><h2><a href="/reports/${encodeURIComponent(r.game_date)}">${esc(simulationDate(r.game_date,r.quality?.calendar))}</a></h2>${tag(r.status||r.ai_status)}</div>${quality(r.quality)}<div class="coverage-line"><span>${fmt(r.quality?.observedHours)} / 24 小时观测</span><progress max="24" value="${Number(r.quality?.observedHours)||0}"></progress><span>统计版本 ${fmt(r.aggregate_version)}</span></div><div class="metrics">${primary.map(key=>metric(labelFor(key),metrics[key]?.value,metrics[key]?`变化 ${metrics[key].change>0?'+':''}${fmt(metrics[key].change)} · ${unitLabel(metrics[key].unit)}`:'尚无数据')).join('')}</div>${r.status==='success'?`<div class="editorial"><h3>城市解读</h3><p>${esc(r.body)}</p></div>`:''}${budget.length?`<section><h3>财政收支</h3>${bars(budget)}</section>`:''}<section id="daily-trends-${index}" class="grid equal"></section>${groups.map(([title,filter])=>{const entries=Object.entries(metrics).filter(([key])=>filter(key));return entries.length?`<details class="report-section" ${title==='住房与需求'?'open':''}><summary>${title} <span class="meta">${entries.length} 项指标</span></summary>${title==='分类统计'?table(['指标','数值','期间变化','单位与口径'],entries.map(([k,m])=>[esc(labelFor(k)),esc(fmt(m.value)),esc(fmt(m.change)),esc(`${unitLabel(m.unit)} · ${periodLabel(m.period)}`)])):bars(entries)}</details>`:'';}).join('')}${!r.metrics?`<p>${esc(r.body||r.ai_markdown||'历史日报')}</p>`:''}${date?'<button id="retry-report">生成本版城市解读</button>':''}</article>`;
  }).join(''):empty('日报正在积累','首个城市快照到达后展示统计卡和趋势。'));
  for(const [index,r] of items.slice(0,4).entries()){
    const data=await api(endpoint('metrics',{keys:'population,money',from:r.game_date,to:r.game_date,limit:200}));
    const node=document.querySelector(`#daily-trends-${index}`);
    if(node)node.innerHTML=['population','money'].map(key=>`<div><h3>${labelFor(key)} · 日内趋势</h3>${chart(data.items.filter(m=>m.metricKey===key).map(m=>({...m,day:m.gameTime})), 'value',labelFor(key))}</div>`).join('');
  }
  document.querySelector('#retry-report')?.addEventListener('click',async e=>{e.target.disabled=true;try{const r=await api(endpoint(`reports/${encodeURIComponent(date)}/retry`),{method:'POST',body:{}});toast(r.data.jobId?'解读任务已提交，可稍后刷新':'请先配置模型');}catch(error){toast(error.message);}finally{e.target.disabled=false;}});
}
