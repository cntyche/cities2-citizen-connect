// Same monitor settings as http-replay, with no workload or competing client.
import fs from 'node:fs';
import os from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { options } from './lib.mjs';
const opt=options({duration:'6000'}),loop=monitorEventLoopDelay({resolution:10});
loop.enable();await new Promise(resolve=>setTimeout(resolve,Number(opt.duration)));loop.disable();
const result={platform:process.platform,release:os.release(),node:process.version,resolutionMs:10,durationMs:Number(opt.duration),samples:loop.count,p50Ms:loop.percentile(50)/1e6,p99Ms:loop.percentile(99)/1e6,maxMs:loop.max/1e6,definition:'raw monitorEventLoopDelay histogram; sampling interval is included, no baseline subtraction'};
if(opt.out)fs.writeFileSync(opt.out,JSON.stringify(result,null,2));console.log(JSON.stringify(result));
