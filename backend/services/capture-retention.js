import { gzipSync } from 'node:zlib';
import { archiveParts,readRawPart } from '../store/raw-archive.js';
import { statements,parse } from './common.js';
export { runtimeRetentionCandidates } from '../store/runtime.js';
export function capturePayload(db,captureId,index,payload){return payload?.length?payload:gzipSync(readRawPart(db,captureId,index));}
export function archiveCapturePayloads(db,{before,defaultRetentionHours=24,...options}={}){const config=parse(statements(db)("SELECT value_json FROM app_settings WHERE key='config'").get()?.value_json,{}),hours=config.storage?.rawCaptureRetentionHours??defaultRetentionHours;return archiveParts(db,{...options,before:before||new Date(Date.now()-hours*3600000).toISOString()});}
