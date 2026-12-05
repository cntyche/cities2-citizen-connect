import { parentPort, workerData } from 'node:worker_threads';
import { openDatabase } from '../db.js';
import { createIngestion } from '../services/ingestion.js';
import { createIdentity } from '../services/identity.js';
import { defaults, loadConfig } from '../config.js';
import { archiveCapturePayloads } from '../services/capture-retention.js';

const db = openDatabase(workerData.filename);
let events = [];
const ingestion = createIngestion(db, createIdentity(db, () => defaults), event => events.push(event));
const defaultRetentionHours=loadConfig().storage.rawCaptureRetentionHours;
const retention=setInterval(()=>{try{archiveCapturePayloads(db,{defaultRetentionHours});}catch(error){console.error('Capture archive:',error.message);}},60000);retention.unref();
parentPort.on('message', ({ requestId, payload }) => {
  events = [];
  try { const result = ingestion.ingest(payload); parentPort.postMessage({ requestId, result, events }); }
  catch (error) { parentPort.postMessage({ requestId, error: { message: error.message, status: error.status, code: error.code } }); }
});
