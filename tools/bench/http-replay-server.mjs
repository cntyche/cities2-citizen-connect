// IPC host for --isolated-client. Corpus, fetch, stringify and response/SSE
// parsing stay in the parent load generator; only the real server is measured.
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { openDatabase } from '../../backend/db.js';
import { createServer } from '../../backend/server.js';
const db=openDatabase(process.argv[2]),server=createServer({db}),loop=monitorEventLoopDelay({resolution:10});
const gaps=[];let writes=0,busyLogs=0;
const error=console.error;
console.error=(...args)=>{if(/SQLITE_BUSY|database (?:is )?(?:locked|busy)/i.test(args.map(String).join(' ')))busyLogs++;error(...args);};
server.on('request',(req,res)=>{
  if(req.url!=='/api/v1/stream')return;
  const write=res.write;let last;
  res.write=function(chunk,...args){if(String(chunk).startsWith('event: update')){const now=performance.now();if(last!=null)gaps.push(now-last);last=now;writes++;}return write.call(this,chunk,...args);};
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
process.send({ready:true,port:server.address().port});
process.on('message',async({id,method,args})=>{
  try{
    let result;
    if(method==='bench.writerStatus')result=server.v1.writer.status();
    else if(method==='measure.start'){loop.enable();result=true;}
    else if(method==='measure.stop'){loop.disable();result={eventLoopDelayMs:{p50:+(loop.percentile(50)/1e6).toFixed(1),p99:+(loop.percentile(99)/1e6).toFixed(1),max:+(loop.max/1e6).toFixed(1)},serverWrites:writes,minServerWriteGapMs:gaps.length?+Math.min(...gaps).toFixed(2):null,busyLogs};}
    else if(method==='shutdown'){await new Promise(resolve=>server.close(resolve));await server.writerShutdown;db.close();result=true;}
    else result=await server.v1.writer.call(method,args);
    process.send({id,result});if(method==='shutdown')process.disconnect();
  }catch(error){process.send({id,error:{message:error.message,code:error.code}});}
});
process.on('disconnect',()=>{void new Promise(resolve=>server.close(resolve)).then(()=>{try{db.close();}catch{}});});
