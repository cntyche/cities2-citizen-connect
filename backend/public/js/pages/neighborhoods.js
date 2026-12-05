import { api } from '../api.js';
import { endpoint, store } from '../store.js';
import { esc, fmt, head, empty, avatar, link, raw, metric, table, tag, quality, labels, labelFor, valueLabel, unitLabel, periodLabel, simulationDate, toast } from '../components/ui.js';

const get = (resource, query) => api(endpoint(resource, query));
const page = () => document.querySelector('#page');
const typeNames = { citizen:'市民', household:'家庭', building:'建筑', company:'经营主体', district:'行政区', road:'道路', transport:'公共交通' };
const relationNames = { household_member:'所属家庭',lives_at:'居住建筑',works_for:'经营主体',works_at:'工作建筑',studies_at:'学校',located_in:'行政区',rents:'租赁建筑',address_on:'所在道路' };

export async function businesses(params) {
  const result = await get('businesses', Object.fromEntries(params));
  page().innerHTML = head('建筑与经营', '用熟悉的楼名查看入驻经营、收入、利润和租金。') + quality(result.quality) + (result.items.length ? `<div class="business-grid">${result.items.map(b => `<article class="panel business-card"><div class="business-heading">${avatar(b.id,b.nameAtCapture)}<div><h2>${link(b.id,'building',b.nameAtCapture)}</h2><p class="meta">${esc(b.address || '门牌待采集')} · ${fmt(b.companyCount)} 个经营主体</p></div></div><div class="metrics compact">${metric('经营收入',b.totals.income,'最近统计值')}${metric('经营利润',b.totals.profit,'最近统计值')}${metric('租金支出',b.totals.rentPaid,'周期待确认')}${metric('雇员',b.totals.employeeCount,'已观测人数')}</div><p><a href="/buildings/${encodeURIComponent(b.id)}">查看建筑、入驻与租约 →</a></p></article>`).join('')}</div>` : empty('经营建筑正在建立', '企业和租赁建筑的关联分批到达后，以建筑名称展示。')) + (result.nextCursor ? `<a class="page-next" href="/companies?cursor=${encodeURIComponent(result.nextCursor)}">下一页建筑 →</a>` : '');
}

function factValue(key,value,o) {
  if (value == null) return '暂无有效观测';
  if (key.endsWith('Id')) { const r=o.relations.find(r=>r.to_id===value);return link(value,r?.kind || 'subject',r?.nameAtCapture || r?.current_name || labels[key] || '查看档案'); }
  if (key==='educationLevel') return ['未受教育','小学程度','中学程度','大学程度','高等教育'][value] || '教育程度待确认';
  if (key==='schoolLevel') return ['学段待确认','小学','中学','学院','大学'][value] || '学段待确认';
   if (key==='tenantListPartial' && o.snapshot.data?.tenantDetailsScope==='sample_households') return '仅保存样本家庭与额外采集，不展开全楼住户';
   if (key==='tenantListPartial' || key==='geometryPartial') return value ? '分批采集中' : '该次扫描已收齐';
  if (key==='tenancyComplete') return value ? '该次扫描已收齐' : '采集中';
  if (typeof value==='object') return raw('查看明细',value);
  return esc(fmt(valueLabel(value,key)));
}

export async function neighborhoodProfile(resource,id) {
  const result=await get(`${resource}/${encodeURIComponent(id)}`), o=result.data, d=o.snapshot?.data || {};
  const [history,names]=await Promise.all([get(`subjects/${encodeURIComponent(id)}/history`,{limit:12}),get(`subjects/${encodeURIComponent(id)}/names`)]);
  const name=o.operatingBuilding?.name || o.nameAtCapture || o.currentName;
  const financialIncome=o.kind==='household'?'家庭收入':o.kind==='company'?'经营收入':'预算总收入';
  const suppressed=new Set(['period','unit','geometry','footprint','position','tenantIds','memberIds','brandName','flags','healthFlags','lineFlags','id','kind','name','evidenceIds','coverage','land_valueCoverage','ground_pollutionCoverage','air_pollutionCoverage','noise_pollutionCoverage','method','landValueMethod','trafficMethod','passengerMethod','tenantsObservedFrame','tenantsScanStartFrame']);
  const keyMetrics=o.kind==='citizen'?['health','wellbeing','happiness']:o.kind==='building'?['tenantCount','rent','issueCount']:o.kind==='household'?['income','rent','resourcesRaw']:o.kind==='company'?['income','profit','employeeCount']:o.kind==='district'?['samplePopulation','sampleHouseholds','weightedHealth','weightedHouseholdIncome','observedBuildingRent','propertyCount']:[];
  const displayKey=k=>k==='income'?financialIncome:labelFor(k);
  const hero=keyMetrics.map(k=>metric(displayKey(k),d[k],k==='rent'?'最近租约原始值 · 周期待确认':k==='income'?'最近统计值': '最近有效观测')).join('');
  const residence=d.homeBuildingId || (o.kind==='household'?d.propertyId:null);
   const evidenceSummary={...o.snapshot.quality,observedFrame:o.observedFrame,period:periodLabel(d.period),unit:unitLabel(d.unit),coverage:d.coverage,...Object.fromEntries(Object.entries(d).filter(([k])=>k.endsWith('Coverage'))),evidenceCount:d.evidenceCount};
   page().innerHTML=`<p class="eyebrow">${typeNames[o.kind] || '城市'}档案</p><div class="profile-head">${avatar(id,name)}<div><h1>${esc(name)}</h1><p class="meta">${esc(o.snapshot.name?.address || o.operatingBuilding?.address || '')} · ${esc(simulationDate(o.observedDate))} ${esc(o.snapshot.observedGameTime || '')}</p>${o.operatingBuilding?`<p class="meta">${link(o.operatingBuilding.id,'building','查看经营所在建筑')} · 经营主体：${esc(o.nameAtCapture)}</p>`:''}</div><div class="actions"><button id="watch">${o.watched?'★ 已关注':'☆ 关注'}</button><button id="read-refresh">更新档案</button></div></div>${quality(result.quality)}<p class="meta">显示已采集的历史快照。名称随业务采样检查变化，租金与住户按周期更新。</p><div id="request-status"></div><div class="metrics">${hero}</div>${residence?'<section id="residence" class="panel residence-panel"><h2>居住建筑</h2><p>正在读取住宅档案…</p></section>':''}<div class="grid equal"><section><div class="panel"><h2>已观测状态</h2><div class="facts">${Object.entries(d).filter(([k])=>!suppressed.has(k)&&!keyMetrics.includes(k)).map(([k,v])=>`<div class="fact"><small>${esc(displayKey(k))}</small><div>${factValue(k,v,o)}</div></div>`).join('') || '<p class="meta">详细资料尚在分批采集中。</p>'}</div><p class="meta">${esc(periodLabel(d.period))} · ${esc(unitLabel(d.unit))}</p></div>${o.kind==='household'?`<section class="panel"><h2>家庭成员</h2><div class="member-list">${(o.members||[]).map(m=>`<p>${link(m.id,m.kind,m.name)}</p>`).join('')||'<p>家庭成员待分批采集</p>'}</div></section>`:''}<section id="related-content" class="panel"></section><div class="panel"><h2>历史观测</h2>${history.items.map(h=>`<div class="timeline-row"><strong>${esc(simulationDate(h.game_date))} · ${esc(h.snapshot?.observedGameTime||'')}</strong><p>${esc(h.snapshot?.name?.displayName||name)} · 观测帧 ${fmt(h.observed_frame)}</p>${raw('查看当时状态',{...h.snapshot.data,quality:h.snapshot.quality})}</div>`).join('')}</div></section><section><div class="panel"><h2>城市中的联系</h2><div class="relations">${o.relations.map(r=>`<div class="relation"><span>${esc(relationNames[r.relation_type]||'关联对象')}</span>${link(r.to_id,r.kind,r.nameAtCapture||r.current_name)}</div>`).join('')||'<p class="meta">关联数据等待分批采集</p>'}</div></div><div class="panel"><h2>名称与门牌</h2>${names.items.map(n=>`<div class="timeline-row"><strong>${esc(n.name)}</strong><p>${esc(n.address||'暂无道路门牌')} · ${esc(valueLabel(n.source))}</p><small class="meta">首次观测帧 ${fmt(n.observed_frame)}</small></div>`).join('')}</div><div class="panel"><h2>采集覆盖与来源</h2><p>${d.evidenceCount!=null?`${fmt(d.evidenceCount)} 条来源证据`:'每项数据保留独立观测时点与来源。'}</p>${d.tenantsObservedFrame?`<p>租约观测帧 ${fmt(d.tenantsObservedFrame)}</p>`:''}${raw('查看覆盖摘要',evidenceSummary)}</div>${d.position?`<p><a href="/map?focus=${encodeURIComponent(id)}">在地图中定位 →</a></p>`:''}</section></div>`;
  document.querySelector('#watch').onclick=async e=>{try{await api(endpoint(`watchlist/${encodeURIComponent(id)}`),{method:'PUT',body:{enabled:!o.watched}});o.watched=!o.watched;e.target.textContent=o.watched?'★ 已关注':'☆ 关注';}catch(error){toast(error.message);}};
  document.querySelector('#read-refresh').onclick=async e=>{e.target.disabled=true;try{const r=await api(endpoint(`subjects/${encodeURIComponent(id)}/refresh`),{method:'POST',body:{scopes:['profile','names','relations']}});document.querySelector('#request-status').innerHTML=`<div class="notice">${tag(r.data.status)} ${esc(r.data.reason||'已提交更新，完成后点击刷新查看。')}${r.data.requestId?'<button id="check-request">检查更新</button>':''}</div>`;document.querySelector('#check-request')?.addEventListener('click',async()=>{const j=await api(`/api/v1/jobs/${r.data.requestId}`);if(j.data.status==='complete')await neighborhoodProfile(resource,id);else toast(valueLabel(j.data.status));});}catch(error){toast(error.message);}finally{e.target.disabled=false;}};
  if(residence){try{
    const [r,family]=await Promise.all([get(`buildings/${encodeURIComponent(residence)}`),d.householdId?get(`households/${encodeURIComponent(d.householdId)}`).catch(()=>null):null]);
    const b=r.data,bd=b.snapshot.data,household=o.kind==='household'?o:family?.data;
    document.querySelector('#residence').innerHTML=`<div class="section-title"><h2>居住在 ${link(b.id,'building',b.nameAtCapture)}</h2><a href="/buildings/${encodeURIComponent(b.id)}">住户与租金 →</a></div><p class="meta">${esc(b.snapshot.name.address||'门牌待采集')} · 租约观测帧 ${fmt(bd.tenantsObservedFrame??b.observedFrame)}</p><div class="metrics compact">${metric('建筑住户数',bd.tenantCount,'家庭与经营主体租约')}${metric('建筑总租金',bd.rent,'游戏原始值 · 周期待确认')}${metric('本家庭租金',household?.snapshot.data?.rent,'最近家庭租约值')}</div>${household?`<p>${link(household.id,'household',household.nameAtCapture)} · ${household.members?.length||household.snapshot.data?.memberIds?.length||0} 位已观测家庭成员</p>`:''}`;
  }catch(error){document.querySelector('#residence').innerHTML=`<h2>居住建筑</h2>${link(residence,'building','查看住宅档案')}<p class="meta">${esc(error.message)}</p>`;}}
  if(o.kind==='building') await loadTenants(id);
  else {const r=await get(`subjects/${encodeURIComponent(id)}/activity`);document.querySelector('#related-content').innerHTML=`<h2>相关微谈</h2>${r.items.map(p=>`<p><a href="/posts/${encodeURIComponent(p.id)}">${esc(p.body.slice(0,100))}</a></p>`).join('')||'<p class="meta">尚无相关微谈</p>'}`;}
}

async function loadTenants(id,cursor='') {
  const r=await get(`buildings/${encodeURIComponent(id)}/tenants`,{limit:30,...(cursor?{cursor}:{})});
  const node=document.querySelector('#related-content');
  if(!cursor)node.innerHTML=`<h2>${r.quality.scope==='sample_households'?'样本家庭与入驻经营':'住户、家庭与入驻经营'}</h2><p class="meta">详细记录 ${fmt(r.quality.observed)} 个 · 建筑租户总数 ${fmt(r.quality.total)} · 观测帧 ${fmt(r.quality.observedFrame)}</p><p class="meta">${esc(r.quality.reason)}</p><div id="tenant-list"></div><div id="tenant-more"></div>`;
  document.querySelector('#tenant-list').insertAdjacentHTML('beforeend',r.items.map(t=>`<article class="tenant-row"><div><strong>${link(t.id,t.kind,t.nameAtCapture)}</strong><span class="tag">${typeNames[t.kind]||'租户'}</span></div><div class="tenant-values"><span>租金 <b>${fmt(t.snapshot.data?.rent)}</b></span>${t.kind==='company'?`<span>收入 <b>${fmt(t.snapshot.data?.income)}</b></span><span>利润 <b>${fmt(t.snapshot.data?.profit)}</b></span>`:`<span>家庭收入 <b>${fmt(t.snapshot.data?.income)}</b></span>`}</div>${t.members?.length?`<p>家庭成员：${t.members.map(m=>link(m.id,m.kind,m.name)).join(' · ')}</p>`:''}<small class="meta">最近观测原始值 · 周期待确认</small></article>`).join('')||(!cursor?'<p>住户列表正在分批采集</p>':''));
  document.querySelector('#tenant-more').innerHTML=r.nextCursor?'<button id="more-tenants">加载更多住户</button>':'';
  document.querySelector('#more-tenants')?.addEventListener('click',async e=>{e.target.disabled=true;try{await loadTenants(id,r.nextCursor);}catch(error){toast(error.message);e.target.disabled=false;}});
}
