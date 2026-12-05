import { fieldLabels, labelFor, valueLabel, unitLabel, periodLabel, simulationDate } from '../locale.js';
export { labelFor, valueLabel, unitLabel, periodLabel, simulationDate };
export const labels=fieldLabels;
export const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
export const fmt=value=>value==null?'—':typeof value==='number'?value.toLocaleString('zh-CN',{maximumFractionDigits:2}):String(value);
export const fmtValue=(value,unit)=>value==null?'暂无有效观测':`${fmt(value)}${unit?` ${unitLabel(unit)}`:''}`;
export const paths={citizen:'citizens',company:'companies',household:'households',building:'buildings',road:'roads',district:'districts',transport:'transport'};
export const kindNames={citizen:'市民',company:'经营主体',household:'家庭',building:'建筑',road:'道路',district:'行政区',transport:'公共交通'};
export function tag(value){const names={available:'有效观测',missing:'尚无数据',unsupported:'数据源不支持',partial:'部分覆盖',stale:'历史缓存',pending:'等待生成',running:'处理中',success:'智能解读',failed:'生成失败',skipped:'事实内容',quota_limited:'达到配额',invalid_output:'结果未通过校验',complete:'已完成',accumulating:'积累数据',queued:'已排队',unavailable:'会话不可用',expired:'请求过期',staging:'接收中'};return `<span class="tag ${['missing','partial','stale','quota_limited','unsupported','staging'].includes(value)?'warn':['failed','invalid_output'].includes(value)?'error':''}">${esc(names[value]||valueLabel(value)||'待观测')}</span>`;}
export function head(title,subtitle){return `<div class="page-head"><div><p class="eyebrow">城市生活 · 市长视角</p><h1>${esc(title)}</h1><p>${esc(subtitle)}</p></div><span class="tag">市长工作台</span></div>`;}
export function empty(title,text){return `<div class="empty"><span class="empty-icon">◌</span><h2>${esc(title)}</h2><p>${esc(text)}</p></div>`;}
export function avatar(id,name){let hue=0;for(const c of String(id||''))hue=(hue*31+c.charCodeAt(0))%360;return `<span class="avatar" style="--hue:${hue}">${esc((name||'市').slice(0,1))}</span>`;}
export function link(id,kind,name){return id?`<a href="/${paths[kind]||'subjects'}/${encodeURIComponent(id)}">${esc(name||'查看档案')} ↗</a>`:'暂无关联';}
function readable(value,key='',depth=0){
  if(value==null)return '<span class="muted-value">暂无有效观测</span>';
  if(/^(.*Ids|id|.*Id|.*_id|.*_json|localizedNameId|nameArgs|rawNameType|readSamplesMs)$/.test(key))return `<span class="meta">${Array.isArray(value)?`${fmt(value.length)} 条来源记录`:'来源记录已保留'}</span>`;
  if(typeof value!=='object')return `<span>${esc(fmt(valueLabel(value,key)))}</span>`;
  if(depth>4)return `<span class="meta">${Array.isArray(value)?value.length:Object.keys(value).length} 项观测</span>`;
  if(Array.isArray(value))return value.length?`<ul class="readable-list">${value.slice(0,30).map(v=>`<li>${readable(v,key,depth+1)}</li>`).join('')}${value.length>30?`<li>另有 ${value.length-30} 项记录</li>`:''}</ul>`:'<span class="meta">暂无记录</span>';
  return `<dl class="readable-data">${Object.entries(value).filter(([k])=>!['facts_json','quality_json','data_json'].includes(k)).map(([k,v])=>`<div><dt>${esc(/Ids$/.test(k)?'来源引用':/Id$|_id$/.test(k)?'记录标识':labelFor(k))}</dt><dd>${readable(v,k,depth+1)}</dd></div>`).join('')}</dl>`;
}
export function raw(title,value){return `<details class="evidence"><summary>${esc(title)}</summary><div class="evidence-body">${readable(value)}</div></details>`;}
export function metric(label,value,note){return `<div class="metric"><span>${esc(label)}</span><strong>${esc(fmt(value))}</strong><small>${esc(note||'最后有效观测')}</small></div>`;}
export function table(columns,rows){return `<div class="table-wrap"><table><thead><tr>${columns.map(c=>`<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(cell=>`<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;}
export function quality(q){return q&&Object.keys(q).length?`<p class="meta">${tag(q.availability||q.status||'available')} ${esc(valueLabel(q.reason||q.method||'','reason'))}${q.observedFrame!=null?` · 观测帧 ${fmt(q.observedFrame)}`:''}${typeof q.coverage==='number'?` · 覆盖 ${fmt(q.coverage)}`:''}</p>`:'';}
export function postCard(p){return `<article class="post"><div class="author">${avatar(p.author_id,p.authorName)}<div><strong>${p.author_id?link(p.author_id,p.authorKind||'citizen',p.authorName):esc(p.authorName||'城市观察')}</strong><span class="meta">${esc(simulationDate(p.game_date,p.calendar))} · ${esc(valueLabel(p.topic||'城市生活'))} · ${esc(valueLabel(p.source_kind))}</span></div></div><div class="post-body">${esc(p.body)}</div><div class="post-foot"><span>${tag(p.aiStatus||p.status)} · ♡ ${fmt(p.likes||0)}</span><a href="/posts/${encodeURIComponent(p.id)}">查看讨论与证据 →</a></div></article>`;}
export function chart(points,key='value',label=''){
  const values=points.filter(p=>Number.isFinite(p[key]));if(!values.length)return empty('暂无有效趋势','等待同口径历史观测。');
  const min=Math.min(...values.map(p=>p[key])),max=Math.max(...values.map(p=>p[key]));
  const coords=values.map((p,i)=>[60+i/Math.max(1,values.length-1)*780,180-(p[key]-min)/(max-min||1)*140]);
  return `<svg class="chart" viewBox="0 0 900 230" role="img" aria-label="${esc(label)}"><line class="chart-grid" x1="60" x2="840" y1="180" y2="180"/><line class="chart-grid" x1="60" x2="840" y1="40" y2="40"/><path class="chart-fill" d="M${coords[0][0]},180 L${coords.map(p=>p.join(',')).join(' L')} L${coords.at(-1)[0]},180 Z"/><path class="chart-line" d="M${coords.map(p=>p.join(',')).join(' L')}"/>${coords.map((p,i)=>`<circle cx="${p[0]}" cy="${p[1]}" r="4" fill="#268d7b"><title>${esc(values[i].day||values[i].gameDate||'')}: ${fmt(values[i][key])}</title></circle>`).join('')}<text x="60" y="215" class="chart-label">${esc(values[0].day||values[0].gameDate||'')}</text><text x="840" y="215" class="chart-label" text-anchor="end">${esc(values.at(-1).day||values.at(-1).gameDate||'')}</text><text x="60" y="28" class="chart-label">${fmt(max)}</text><text x="60" y="175" class="chart-label">${fmt(min)}</text></svg>`;
}
export function toast(text){const node=document.querySelector('#toast');node.textContent=text;node.hidden=false;setTimeout(()=>{node.hidden=true;},4500);}
