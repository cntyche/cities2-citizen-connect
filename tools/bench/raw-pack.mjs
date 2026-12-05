// Exercise the actual two-database packer on a fresh corpus fixture. Retain all
// scratch files; no production database or immutable corpus is modified.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { options,scratch,readCorpus,bindSessions,retarget,mib } from './lib.mjs';
import { openDatabase } from '../../backend/db.js';
import { defaults } from '../../backend/config.js';
import { createIdentity } from '../../backend/services/identity.js';
import { createIngestion } from '../../backend/services/ingestion.js';
import { archiveParts,readRawPart } from '../../backend/store/raw-archive.js';

const opt=options({corpus:'artifacts/bench/corpus.ndjson.gz'});
delete process.env.OPENAI_API_KEY;
const dir=scratch('raw-pack'),file=path.join(dir,'work.db'),db=openDatabase(file),originals=new Map();
try {
  const {header,captures}=readCorpus(opt.corpus),identity=createIdentity(db,()=>defaults),bindings=bindSessions(identity,header),ingestion=createIngestion(db,identity);
  for(const c of captures){const payload=retarget(c.payload,bindings);await ingestion.ingest(payload);originals.set(payload.captureId,readRawPart(db,payload.captureId,payload.partIndex));}
  const results=[],start=performance.now();
  while(db.prepare('SELECT COUNT(*) n FROM capture_parts WHERE pack IS NULL').get().n){const result=archiveParts(db,{before:'2999',budgetMs:300});assert.ok(result.parts>0);results.push(result);}
  const packMs=performance.now()-start;
  for(const [key,raw] of originals)assert.deepEqual(readRawPart(db,key,0),raw,`lossless raw part ${key}`);
  assert.equal((await ingestion.ingest(retarget(captures[0].payload,bindings))).duplicate,true);
  const archive=path.join(dir,'raw-archive.db'),cold=new DatabaseSync(archive,{readOnly:true});
  const sizes=cold.prepare('SELECT COUNT(*) packs,SUM(raw_bytes) rawBytes,SUM(length(data)) compressedBytes,MAX(raw_bytes) maxPackRawBytes FROM packs').get();
  const members=cold.prepare('SELECT COUNT(*) n FROM pack_members').get().n;
  cold.close();
  console.log(JSON.stringify({captures:captures.length,members,...sizes,rawMiB:mib(sizes.rawBytes),compressedMiB:mib(sizes.compressedBytes),archiveFileBytes:fs.statSync(archive).size,archiveMiB:mib(fs.statSync(archive).size),packMs:+packMs.toFixed(1),passes:results.length,losslessParts:originals.size,hotPayloads:db.prepare('SELECT COUNT(*) n FROM capture_parts WHERE payload IS NOT NULL').get().n,duplicate:true,scratch:dir},null,2));
} finally {db.close();}
