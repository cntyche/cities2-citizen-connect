import { api } from './js/api.js';
import { store, remember } from './js/store.js';
import { router, navigate } from './js/router.js';
import { esc, empty, toast, valueLabel } from './js/components/ui.js';
import { renderPage } from './js/pages/pages.js';
import { streamEvents } from './js/stream.js';

const nav = [['/', '⌂', '城市首页'], ['/feed', '◉', '微谈广场'], ['/citizens', '♧', '市民样本档案'], ['/companies', '▦', '建筑与经营'], ['/districts', '◇', '行政区'], ['/reports', '▤', '城市日报'], ['/forecasts', '↗', '发展预测'], ['/land-values', '⌁', '地价与租金'], ['/map', '⌖', '城市地图'], ['/rankings', '≡', '排行榜'], ['/watchlist', '☆', '市长关注'], ['/settings', '⚙', '运行与设置']];
document.querySelector('#navigation').innerHTML = nav.map(([path, icon, title]) => `<a href="${path}" class="nav-item" data-nav="${path}"><span class="glyph">${icon}</span>${title}</a>`).join('');
let rendering = false, rerender = false;
async function render() {
  if (rendering) { rerender = true; return; }
  rendering = true;
  for (const node of document.querySelectorAll('[data-nav]')) node.classList.toggle('active', node.dataset.nav === '/' ? location.pathname === '/' : location.pathname.startsWith(node.dataset.nav));
  try { await renderPage(); } catch (error) { document.querySelector('#page').innerHTML = empty('暂时无法取得此页面', error.message) + '<button id="page-retry">重试</button>'; document.querySelector('#page-retry').onclick = render; }
  finally { rendering = false; if (rerender) { rerender = false; void render(); } }
}
async function timelines() {
  if (!store.city) return;
  store.timelines = (await api(`/api/v1/cities/${encodeURIComponent(store.city)}/timelines`)).items;
  if (!store.timelines.some(t => t.id === store.timeline)) store.timeline = store.timelines[0]?.id || '';
  document.querySelector('#timeline-select').innerHTML = store.timelines.map((t, i) => `<option value="${esc(t.id)}" ${t.id === store.timeline ? 'selected' : ''}>${t.reason === 'legacy' ? '旧协议历史' : `${i === 0 ? '最近会话' : '历史分支'} · ${t.id.slice(0, 8)}`}</option>`).join(''); remember();
}
async function cities() {
  store.cities = (await api('/api/v1/cities')).items;
  if (!store.cities.some(c => c.id === store.city)) store.city = store.cities[0]?.id || '';
  if (store.city.startsWith('legacy:') && store.status?.cityKey && store.cities.some(c => c.id === store.status.cityKey)) { store.city = store.status.cityKey; store.timeline = store.status.timelineId; }
  document.querySelector('#city-select').innerHTML = store.cities.length ? store.cities.map(c => `<option value="${esc(c.id)}" ${c.id === store.city ? 'selected' : ''}>${esc(c.name)}${c.id===store.status?.cityKey&&store.status?.collectorOnline?' · 当前游戏':c.identityStatus==='legacy'?' · 旧版历史':' · 历史会话'}</option>`).join('') : '<option>等待游戏城市</option>';
  await timelines();
}
async function status() {
  try {
    const { data } = await api('/api/v1/status'); store.status = data;
    document.querySelector('#backend-version').textContent=data.version?`天际线日报社 / ${data.version}`:'天际线日报社';
    document.querySelector('#status-dot').classList.toggle('online', data.collectorOnline);
    document.querySelector('#connection').textContent = data.gameLoaded ? data.paused ? '游戏暂停 · 采集在线' : '游戏已连接' : data.collectorOnline ? '采集器在线 · 等待存档' : '后端在线 · 等待游戏';
    const other=data.collectorOnline&&store.city&&store.city!==data.cityKey;
    const note = store.frame ? `正在查看历史帧 ${store.frame}。` : other?'正在浏览历史会话，当前游戏已有新的独立采集记录。':!data.collectorOnline ? '采集器离线，当前显示最后有效观测。加载游戏存档后自动连接。' : '';
    document.querySelector('#notice').innerHTML = note ? `<div class="notice">${esc(note)}${other?' <button id="switch-live">查看当前游戏</button>':''}</div>` : '';
    document.querySelector('#switch-live')?.addEventListener('click',async()=>{store.city=data.cityKey;store.timeline=data.timelineId;store.frame='';await cities();await status();await render();});
  } catch {
    document.querySelector('#connection').textContent = '后端连接中断';
    document.querySelector('#status-dot').classList.remove('online');
    document.querySelector('#notice').innerHTML = '<div class="notice offline">无法连接本机后端。保留当前页面；离线缓存会标注缓存时点。</div>';
  }
}
document.querySelector('#city-select').onchange = async e => { store.city = e.target.value; store.timeline = ''; store.frame = ''; await timelines(); await render(); };
document.querySelector('#timeline-select').onchange = async e => { store.timeline = e.target.value; store.frame = ''; document.querySelector('#as-of').value = ''; remember(); await render(); };
document.querySelector('#as-of').onchange = async e => { store.frame = e.target.value; await status(); await render(); };
document.querySelector('#refresh').onclick = async () => { try { await cities(); await status(); await render(); } catch (e) { toast(e.message); } };
document.querySelector('#global-search').onsubmit = e => { e.preventDefault(); navigate(`/search?q=${encodeURIComponent(document.querySelector('#search-input').value)}`); };
window.addEventListener('cached-data', e => { document.querySelector('#notice').innerHTML = `<div class="notice offline">离线缓存 · 保存于 ${esc(e.detail)}，当前游戏状态未知。</div>`; });
router(render);
await status();
try { await cities(); } catch { /* Connection state below remains explicit. */ }
await status(); await render();
setInterval(status, 10000);
const stream = new EventSource('/api/v1/stream');
let updateTimer;
stream.addEventListener('update', e => {
  for (const event of streamEvents(JSON.parse(e.data))) if (event.type === 'read_request') toast(`档案刷新：${valueLabel(event.status)}`);
  clearTimeout(updateTimer); updateTimer = setTimeout(async () => { if (!store.city || !store.cities.some(c => c.id === store.status?.cityKey)) { await cities(); await render(); } await status(); }, 500);
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/service-worker.js').catch(() => {});
