// Reproducible protocol conversion, not a simulation of missing game entities.
// In particular the v3 corpus has no Road component markers: retain every road.
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { options,readCorpus } from './lib.mjs';

export function flatten(value) {
  if (!Array.isArray(value)) return value;
  if (value.length && value[0] && typeof value[0] === 'object' && !Array.isArray(value[0])) return value.flatMap(p=>[Math.round(p.x*10)/10,Math.round(p.z*10)/10]);
  return value.map(v=>Array.isArray(v)?flatten(v):typeof v==='number'?Math.round(v*10)/10:v);
}
export function tenancyRow(object) {
  const d=object.data;
  return {subjectId:object.subjectId,entityRef:object.entityRef,name:object.name,observedFrame:d.tenantsObservedFrame??object.observedFrame,scanStartFrame:d.tenantsScanStartFrame??object.observedFrame,tenantCount:d.tenantCount??null,renterCount:d.renterCount??null,households:d.residentialHouseholdCount??null,rent:d.rent??null,complete:d.tenancyComplete??null};
}
export function tenancyObject(row) {
  return {subjectId:row.subjectId,entityRef:row.entityRef,kind:'building',name:row.name,observedFrame:row.observedFrame,relationsComplete:false,data:{period:'unknown',unit:'game_raw',tenantCount:row.tenantCount,renterCount:row.renterCount,residentialHouseholdCount:row.households,rent:row.rent,tenancyComplete:row.complete,tenantsObservedFrame:row.observedFrame,tenantsScanStartFrame:row.scanStartFrame}};
}
export function convertCapture(capture) {
  const c=structuredClone(capture),p=c.payload;p.schemaVersion=4;p.modVersion='0.5.0';p.tenancy=[];
  if(c.domain==='tenancy') {
    for(const o of p.objects) if(o.kind==='building'&&o.quality?.reason!=='related_identity')p.tenancy.push(tenancyRow(o));
    p.objects=[];p.relations=[];
  }
  for(const o of p.objects)for(const key of ['geometry','footprint','curves'])if(o.data?.[key])o.data[key]=flatten(o.data[key]);
  if(!p.objects.length&&!p.metrics.length&&!p.events?.length&&!p.layers?.length&&!p.tenancy.length)p.quality.emptyDomain=true;
  return c;
}
// Only join adjacent pages from the SAME simulation time/date/scan. Preserve all
// per-object frames and the last scan progress. A repeated subject forces a page
// boundary: JSON objects cannot contain two observations for one identity.
export function repage(captures,targetKiB=128) {
  const output=[];let page=null,key=null;
  const flush=()=>{if(page){output.push(page);page=null;key=null;}};
  for(const c of captures) {
    const p=c.payload,q=p.quality;
    const eligible=q?.scanId&&p.partCount===1&&!p.events?.length&&!p.layers?.length&&!p.metrics.length;
    const nextKey=eligible?JSON.stringify([p.sessionId,c.domain,p.kind,p.reason,p.gameDate,p.gameTime,p.paused,p.selectedSpeed,p.frameStart,q.scanId]):null;
    if(!eligible){flush();output.push(c);continue;}
    const ids=new Set([...(page?.payload.objects||[]),...(page?.payload.tenancy||[])].map(o=>o.subjectId));
    let merged;
    if(page&&key===nextKey&&!p.objects.some(o=>ids.has(o.subjectId))&&!p.tenancy?.some(o=>ids.has(o.subjectId))) {
      merged=structuredClone(page);const m=merged.payload;
      m.objects.push(...p.objects);m.relations.push(...p.relations);m.tenancy.push(...(p.tenancy||[]));m.frameEnd=Math.max(m.frameEnd,p.frameEnd);m.quality={...q};
      if(m.objects.length>256||m.tenancy.length>1024||Buffer.byteLength(JSON.stringify(m))>targetKiB*1024)merged=null;
    }
    if(merged){page=merged;continue;}
    flush();page=structuredClone(c);key=nextKey;
  }
  flush();return output;
}
export function convertCorpus(corpus,{pages=false,targetKiB=128}={}) {
  const header=structuredClone(corpus.header);header.protocolConversion={sourceSchema:3,schema:4,tenancy:'narrow',geometry:'xz-flat-0.1',roads:'retained; source has no verified Road component markers',repage:pages,targetPartKiB:targetKiB};
  for(const s of header.sessions){s.modVersion='0.5.0';s.capabilities={...s.capabilities,schema:4,tenancy:true,geometry:'xz-flat-0.1'};}
  let captures=corpus.captures.map(convertCapture);if(pages)captures=repage(captures,targetKiB);header.captures=captures.length;
  return {header,captures};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) {
  const opt=options({corpus:'artifacts/bench/corpus.ndjson.gz'});if(!opt.out)throw new Error('--out required (never overwrite original corpus)');
  if(path.resolve(opt.out)===path.resolve(opt.corpus)||fs.existsSync(opt.out))throw new Error('Output must be a new file');
  const source=readCorpus(opt.corpus),result=convertCorpus(source,{pages:!!opt.repage,targetKiB:Number(opt['target-kib']||128)});
  fs.mkdirSync(path.dirname(path.resolve(opt.out)),{recursive:true});const bytes=Buffer.from([result.header,...result.captures].map(x=>JSON.stringify(x)).join('\n')+'\n');fs.writeFileSync(opt.out,gzipSync(bytes));
  const counts=rows=>({captures:rows.length,objects:rows.reduce((n,c)=>n+c.payload.objects.length,0),relations:rows.reduce((n,c)=>n+c.payload.relations.length,0),tenancy:rows.reduce((n,c)=>n+(c.payload.tenancy?.length||0),0),utf8Bytes:rows.reduce((n,c)=>n+Buffer.byteLength(JSON.stringify(c.payload)),0)});
  console.log(JSON.stringify({source:opt.corpus,out:opt.out,sourceCounts:counts(source.captures),v4Counts:counts(result.captures),conversion:result.header.protocolConversion},null,2));
}
