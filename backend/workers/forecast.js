import { parentPort } from 'node:worker_threads';
import { forecast } from '../forecasts/models.js';
parentPort.on('message', ({ requestId, series, options }) => {
  try { parentPort.postMessage({ requestId, result: forecast(series, options) }); }
  catch (error) { parentPort.postMessage({ requestId, error: error.message }); }
});
