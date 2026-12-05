import { api } from '../api.js';
import { endpoint } from '../store.js';
import { navigate } from '../router.js';
import { esc, head, empty, paths, fmt, link } from '../components/ui.js';
import { decodeFeature } from '../geometry.js';

export async function mapPage() {
  const params=new URLSearchParams(location.search),focusId=params.get('focus'),districtId=params.get('districtId');
  const result=await api(endpoint('map/layers',{...(focusId?{focusId}:{}),...(districtId?{districtId}:{})}));
  const layers=result.items.filter(l=>l.kind!=='entities'), features=(result.items.find(l=>l.kind==='entities')?.features||[]).map(decodeFeature);
  const districts=features.filter(f=>f.kind==='district');
  const colors={residential:'#3a967e',commercial:'#d59632',office:'#5978bf',industrial:'#b8794c',mixed:'#2598ab',service:'#a172b2',transport:'#bd5c68',road:'#72808b',district:'#418e86'};
  const names={residential:'住宅',commercial:'商业',office:'办公',industrial:'工业',mixed:'混合用途',service:'公共服务',transport:'交通设施',road:'道路',district:'行政区'};
  const layerNames={land_value:'地价分布',ground_pollution:'地面污染',air_pollution:'空气污染',noise_pollution:'噪声污染'};
  document.querySelector('#page').innerHTML=head('城市地图','按楼名寻找地点，查看住户、经营与环境数据。')+`<div class="panel"><div class="map-tools"><label>查看图层<select id="map-layer"><option value="entities">建筑与道路</option>${layers.map(l=>`<option value="${esc(l.kind)}">${esc(layerNames[l.kind]||'环境图层')}</option>`).join('')}</select></label><label>行政区<select id="map-district"><option value="">全城</option>${districts.map(d=>`<option value="${esc(d.subjectId)}">${esc(d.name.displayName)}</option>`).join('')}</select></label><label>寻找建筑或道路<input id="map-search" list="map-places" placeholder="输入建筑、道路名称"><datalist id="map-places">${features.filter(f=>f.name?.displayName).slice(0,1000).map(f=>`<option value="${esc(f.name.displayName)}"></option>`).join('')}</datalist></label><button id="map-find">定位</button><button id="zoom-in" aria-label="放大地图">＋</button><button id="zoom-out" aria-label="缩小地图">−</button><button id="reset-map">全城视野</button></div><div class="map-legend">${Object.entries(names).map(([k,n])=>`<span><i class="legend-dot" style="background:${colors[k]}"></i>${n}</span>`).join('')}</div><div class="map-category-controls"><label><input id="show-labels" type="checkbox" checked>显示名称</label><label><input id="show-buildings" type="checkbox" checked>建筑</label><label><input id="show-roads" type="checkbox" checked>道路</label><label><input id="show-districts" type="checkbox" checked>行政区边界</label></div>${features.length||layers.length?'<div class="map-shell"><canvas id="map" aria-label="城市建筑、道路与行政区地图" tabindex="0"></canvas></div><p id="map-meta" class="map-status"></p><div id="map-selection" class="map-selection"><h3>选择一个建筑或地点</h3><p>点击标记查看名称和数据；滚轮缩放，拖动平移，也可搜索楼名定位。</p></div>':empty('等待地图数据','建筑与道路按批次到达。')}<p class="map-extent-note">以游戏平面坐标绘制。${result.quality?.truncated?'当前视野已达到要素上限，可选择行政区缩小范围。':'显示已观测对象，未采集的区域保留空白。'} 底图尚未采集地形与水面。</p></div>`;
  const canvas=document.querySelector('#map'); if(!canvas)return;
  const ctx=canvas.getContext('2d');
  let zoom=1,pan=[0,0],layer='entities',district=districtId||'',selected=null,dragging=null,moved=false,hitTargets=[],width=600,height=560,scale=1,bounds;
  const pointsOf=f=>{const points=[];const walk=v=>{if(Array.isArray(v))v.forEach(walk);else if(v&&Number.isFinite(v.x)&&Number.isFinite(v.z))points.push(v);};walk(f.data?.position);walk(f.data?.geometry);return points;};
  const boundsOf=points=>{if(!points.length)points=[{x:-100,z:-100},{x:100,z:100}];return {minX:Math.min(...points.map(p=>p.x)),maxX:Math.max(...points.map(p=>p.x)),minZ:Math.min(...points.map(p=>p.z)),maxZ:Math.max(...points.map(p=>p.z))};};
  const initialPoints=features.filter(f=>f.kind==='building').flatMap(pointsOf);
  const allBounds=boundsOf(initialPoints.length?initialPoints:features.flatMap(pointsOf));bounds=allBounds;
  const project=p=>[(p.x-(bounds.minX+bounds.maxX)/2)*scale+width/2+pan[0],-(p.z-(bounds.minZ+bounds.maxZ)/2)*scale+height/2+pan[1]];
  const category=f=>f.kind==='building'?f.data.useType||'service':f.kind;
  function choose(f,focus=false){
    selected=f;
    if(focus){const pts=pointsOf(f),p=f.data.position||pts[0];if(p){bounds=f.kind==='district'?boundsOf(pts):{minX:p.x-600,maxX:p.x+600,minZ:p.z-600,maxZ:p.z+600};pan=[0,0];zoom=1;}}
    const d=f.data,propertyLabel=f.kind==='building'?`${fmt(d.tenantCount)} 个已观测租户`:names[f.kind]||'城市地点';
    document.querySelector('#map-selection').innerHTML=`<h3>${link(f.subjectId,f.kind,f.name.displayName)}</h3><p>${esc(f.name.address||propertyLabel)}</p><div class="tenant-values">${f.kind==='building'?`<span>用途：${esc(names[d.useType]||'待分类')}</span><span>住户数：${fmt(d.tenantCount)}</span><span>租金：${fmt(d.rent)}（原始值）</span>`:f.kind==='road'?`<span>路段数：${fmt(d.segmentCount)}</span><span>地价：${fmt(d.landValue)}</span>`:''}<span>观测帧 ${fmt(f.observedFrame)}</span></div><a href="/${paths[f.kind]||'subjects'}/${encodeURIComponent(f.subjectId)}">打开档案与关联数据 →</a>`;draw();
  }
  function draw(){
    if(!canvas.isConnected){resize.disconnect();return;}
    width=Math.max(100,canvas.clientWidth);height=canvas.clientHeight;const dpr=devicePixelRatio||1;canvas.width=width*dpr;canvas.height=height*dpr;ctx.scale(dpr,dpr);
    scale=Math.min((width-70)/Math.max(200,bounds.maxX-bounds.minX),(height-70)/Math.max(200,bounds.maxZ-bounds.minZ))*zoom;
    ctx.fillStyle='#edf2f2';ctx.fillRect(0,0,width,height);hitTargets=[];
    ctx.strokeStyle='#dfe7e6';ctx.lineWidth=1;for(let x=0;x<width;x+=50){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,height);ctx.stroke();}for(let y=0;y<height;y+=50){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(width,y);ctx.stroke();}
    const grid=layers.find(l=>l.kind===layer);
    let gridInfo='';
    if(grid?.cells?.length){const values=grid.cells.map(c=>c.value).filter(Number.isFinite),min=Math.min(...values),max=Math.max(...values);const xs=[...new Set(grid.cells.map(c=>c.x))].sort((a,b)=>a-b),zs=[...new Set(grid.cells.map(c=>c.z))].sort((a,b)=>a-b);const cellW=(xs[1]-xs[0]||100)*scale,cellH=(zs[1]-zs[0]||100)*scale;
      ctx.globalAlpha=.65;for(const c of grid.cells){const [x,y]=project(c);if(x+cellW<0||x-cellW>width||y+cellH<0||y-cellH>height)continue;ctx.fillStyle=c.value==null?'#d2d7d5':`hsl(${155-(c.value-min)/(max-min||1)*125} 42% ${84-(c.value-min)/(max-min||1)*35}%)`;ctx.fillRect(x-cellW/2,y-cellH/2,cellW+1,cellH+1);}ctx.globalAlpha=1;gridInfo=` · ${layerNames[layer]}：${fmt(min)}～${fmt(max)}，浅绿为低、深橙为高（原始值）`;
    }
    const labels=[],showLabels=document.querySelector('#show-labels').checked;
    for(const f of features.filter(f=>f.kind==='district')){
      if(!document.querySelector('#show-districts').checked)continue;const geo=f.data.geometry;if(!Array.isArray(geo)||!geo.length)continue;
      ctx.beginPath();geo.forEach((p,i)=>{const xy=project(p);i?ctx.lineTo(...xy):ctx.moveTo(...xy);});ctx.closePath();ctx.fillStyle=f.subjectId===district?'#6bb5a330':'#659d9712';ctx.fill();ctx.strokeStyle='#4e958a';ctx.setLineDash([6,4]);ctx.lineWidth=1.4;ctx.stroke();ctx.setLineDash([]);
      const p=f.data.position||geo[0],xy=project(p);hitTargets.push({f,x:xy[0],y:xy[1],radius:18});labels.push({f,x:xy[0],y:xy[1],priority:3});
    }
    for(const f of features.filter(f=>f.kind==='road')){
      if(!document.querySelector('#show-roads').checked)continue;const geometry=f.data.geometry;if(!Array.isArray(geometry))continue;ctx.beginPath();let mid;
      for(const curve of geometry){if(!Array.isArray(curve)||curve.length<4)continue;const c=curve.map(project);ctx.moveTo(...c[0]);ctx.bezierCurveTo(...c[1],...c[2],...c[3]);const xy=[(c[0][0]+3*c[1][0]+3*c[2][0]+c[3][0])/8,(c[0][1]+3*c[1][1]+3*c[2][1]+c[3][1])/8];hitTargets.push({f,x:xy[0],y:xy[1],radius:7});mid=xy;}
      ctx.strokeStyle='#ffffff';ctx.lineWidth=Math.max(3,Math.min(8,zoom*2));ctx.stroke();ctx.strokeStyle=selected===f?'#dc7c35':'#7c8b96';ctx.lineWidth=Math.max(1.2,Math.min(4,zoom));ctx.stroke();if(mid&&zoom>1.6)labels.push({f,x:mid[0],y:mid[1],priority:1});
    }
    let visible=0;
    for(const f of features.filter(f=>f.kind!=='road'&&f.kind!=='district')){
      if(!document.querySelector('#show-buildings').checked||!f.data.position)continue;if(district&&f.data.districtId&&f.data.districtId!==district)continue;const [x,y]=project(f.data.position);if(x<0||x>width||y<0||y>height)continue;visible++;
      const radius=selected===f?7:Math.max(3,Math.min(6,zoom*2));ctx.fillStyle=colors[category(f)]||colors.service;ctx.strokeStyle=selected===f?'#172c36':'#ffffff';ctx.lineWidth=selected===f?2.5:1;ctx.beginPath();
      if(zoom>1.5&&f.data.footprint?.length){f.data.footprint.forEach((p,i)=>{const xy=project(p);i?ctx.lineTo(...xy):ctx.moveTo(...xy);});ctx.closePath();}else ctx.rect(x-radius,y-radius,radius*2,radius*2);
      ctx.fill();ctx.stroke();hitTargets.push({f,x,y,radius:Math.max(9,radius)});
      if(selected===f||zoom>2||f.name.customName)labels.push({f,x:x+radius+5,y:y-5,priority:selected===f?5:f.name.customName?2:0});
    }
    const occupied=[];if(showLabels){for(const item of labels.sort((a,b)=>b.priority-a.priority)){if(item.x<5||item.x>width-10||item.y<15||item.y>height-15)continue;const text=item.f.name.displayName;ctx.font=item.priority===3?'600 14px "Microsoft YaHei",sans-serif':'12px "Microsoft YaHei",sans-serif';const w=Math.min(width-20,ctx.measureText(text).width+10),x=Math.min(width-w-5,item.x),y=item.y;const box={x,y:y-13,w,h:18};if(occupied.some(b=>box.x<b.x+b.w&&box.x+box.w>b.x&&box.y<b.y+b.h&&box.y+box.h>b.y))continue;occupied.push(box);ctx.fillStyle='#ffffffdb';ctx.fillRect(box.x-3,box.y,box.w,box.h);ctx.fillStyle=item.priority===3?'#286e62':'#283e48';ctx.fillText(text,x,y);}}
    ctx.fillStyle='#38565c';ctx.font='12px "Microsoft YaHei",sans-serif';ctx.fillText('↑ 坐标北',width-75,23);
    const distance=100/scale,rounded=10**Math.floor(Math.log10(distance));const line=rounded*scale;ctx.fillText(`${fmt(rounded)} 游戏坐标单位`,15,height-24);ctx.fillRect(15,height-17,line,2);
    document.querySelector('#map-meta').textContent=`当前视野 ${visible} 栋建筑/设施 · 已采集 ${features.filter(f=>f.kind==='building').length} 栋建筑、${features.filter(f=>f.kind==='road').length} 条道路、${districts.length} 个行政区${gridInfo}`;
  }
  const resize=new ResizeObserver(draw);resize.observe(canvas);
  for(const selector of ['#show-labels','#show-buildings','#show-roads','#show-districts'])document.querySelector(selector).onchange=draw;
  document.querySelector('#map-layer').onchange=e=>{layer=e.target.value;draw();};
  document.querySelector('#map-district').value=district;
  document.querySelector('#map-district').onchange=e=>{resize.disconnect();navigate(e.target.value?`/map?districtId=${encodeURIComponent(e.target.value)}`:'/map');};
  document.querySelector('#map-find').onclick=async()=>{const text=document.querySelector('#map-search').value.trim();const f=text&&features.find(f=>f.name.displayName.includes(text));if(f)choose(f,true);else if(text){const r=await api(endpoint('search',{q:text,kinds:'building,road,district',limit:1}));if(r.items[0]){resize.disconnect();navigate(`/map?focus=${encodeURIComponent(r.items[0].id)}`);}else document.querySelector('#map-selection').textContent='当前已采集对象中未找到该名称。';}};
  document.querySelector('#map-search').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();document.querySelector('#map-find').click();}};
  document.querySelector('#zoom-in').onclick=()=>{zoom=Math.min(40,zoom*1.5);draw();};document.querySelector('#zoom-out').onclick=()=>{zoom=Math.max(.3,zoom/1.5);draw();};
  document.querySelector('#reset-map').onclick=()=>{if(districtId||focusId){resize.disconnect();navigate('/map');return;}bounds=allBounds;pan=[0,0];zoom=1;district='';document.querySelector('#map-district').value='';draw();};
  canvas.onwheel=e=>{e.preventDefault();zoom=Math.max(.3,Math.min(40,zoom*(e.deltaY<0?1.2:1/1.2)));draw();};
  canvas.onpointerdown=e=>{dragging=[e.clientX,e.clientY];moved=false;canvas.setPointerCapture(e.pointerId);};
  canvas.onpointermove=e=>{if(!dragging)return;const dx=e.clientX-dragging[0],dy=e.clientY-dragging[1];if(Math.abs(dx)+Math.abs(dy)>2)moved=true;pan[0]+=dx;pan[1]+=dy;dragging=[e.clientX,e.clientY];draw();};
  canvas.onpointerup=e=>{dragging=null;if(moved)return;const rect=canvas.getBoundingClientRect(),x=e.clientX-rect.left,y=e.clientY-rect.top;const hit=hitTargets.map(t=>({...t,d:Math.hypot(t.x-x,t.y-y)})).filter(t=>t.d<t.radius).sort((a,b)=>a.d-b.d)[0];if(hit)choose(hit.f);};
  canvas.onpointercancel=()=>{dragging=null;};
  canvas.onkeydown=e=>{if(e.key==='+'||e.key==='=')document.querySelector('#zoom-in').click();if(e.key==='-')document.querySelector('#zoom-out').click();};
  const target=features.find(f=>f.subjectId===focusId)||districts.find(f=>f.subjectId===district);if(target)choose(target,true);else draw();
}
