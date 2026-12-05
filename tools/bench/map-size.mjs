// Exact UTF-8 composition of an existing retained temporary scale fixture.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { options,scratch,copyDatabase } from './lib.mjs';
import { mapLayers } from '../../backend/services/map.js';
const opt=options();if(!opt.db||!opt.out)throw new Error('--db and --out required');
const allowed=path.resolve(process.env.LOCALAPPDATA,'Temp','citizen-connect')+path.sep;if(!path.resolve(opt.db).startsWith(allowed))throw new Error('Only retained citizen-connect temporary fixtures are allowed');
const dir=scratch('map-size'),file=copyDatabase(opt.db,dir),db=new DatabaseSync(file,{readOnly:true}),bytes=value=>Buffer.byteLength(JSON.stringify(value));
try{
  const timeline=db.prepare('SELECT timeline_key FROM timelines ORDER BY id LIMIT 1').get().timeline_key,map=mapLayers(db,timeline,Number.MAX_SAFE_INTEGER,5000),entities=map.items.find(layer=>layer.kind==='entities'),byKind={},dataFields={};
  let featureBytes=0,nameBytes=0;
  for(const f of entities.features){const entry=byKind[f.kind]||={count:0,featureBytes:0,geometryFieldBytes:0,footprintFieldBytes:0};entry.count++;entry.featureBytes+=bytes(f);featureBytes+=bytes(f);nameBytes+=bytes({name:f.name})-2;
    for(const[key,value]of Object.entries(f.data)){const n=bytes({[key]:value})-2;dataFields[key]=(dataFields[key]||0)+n;if(key==='geometry')entry.geometryFieldBytes+=n;if(key==='footprint')entry.footprintFieldBytes+=n;}
  }
  const result={source:opt.db,file,totalUtf8Bytes:bytes(map),features:entities.features.length,entityLayerBytes:bytes(entities),featureObjectBytes:featureBytes,featureArraySeparatorBytes:Math.max(0,entities.features.length-1),nameFieldBytes:nameBytes,layers:map.items.map(layer=>({kind:layer.kind,bytes:bytes(layer),features:layer.features?.length,cells:layer.cells?.length})),byKind,dataFields,definition:'Whole layer/object bytes are exact UTF-8 JSON. Nested field contributions count their key/colon/value (exclude braces); these overlap parent object/layer totals and are not additive across levels.'};fs.writeFileSync(opt.out,JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
}finally{db.close();}
